/**
 * 本机探测与启动：只做「问系统一句话」和「起一个进程」，不含业务判断。
 * 所有函数都不抛异常（出错就返回保守值），因为守护进程最怕自己先崩。
 */
import { spawn } from 'node:child_process'
import net from 'node:net'
import http from 'node:http'
import https from 'node:https'

/** 跑一个命令，拿 stdout/stderr；超时杀掉。永远 resolve。 */
export function runFile(exe, args, { timeoutMs = 15000, cwd } = {}) {
  return new Promise((resolve) => {
    let out = ''
    let err = ''
    let done = false
    let child
    const finish = (code, note) => {
      if (done) return
      done = true
      try {
        child?.kill?.()
      } catch {
        /* 忽略 */
      }
      resolve({ code, stdout: out, stderr: note ? `${err}\n${note}` : err })
    }
    try {
      child = spawn(exe, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      resolve({ code: -1, stdout: '', stderr: String(error?.message ?? error) })
      return
    }
    const timer = setTimeout(() => finish(-1, '超时'), Math.max(1000, timeoutMs))
    timer.unref?.()
    child.stdout?.on('data', (b) => {
      out += b.toString('utf8')
    })
    child.stderr?.on('data', (b) => {
      err += b.toString('utf8')
    })
    child.on('error', (e) => {
      clearTimeout(timer)
      finish(-1, String(e?.message ?? e))
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      finish(typeof code === 'number' ? code : -1, '')
    })
  })
}

/** 后台起一个进程，不等它退出。 */
export function startDetached(exe, args, { cwd } = {}) {
  try {
    const child = spawn(exe, args, {
      cwd,
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
    })
    child.unref()
    return { ok: true, pid: child.pid ?? null }
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) }
  }
}

/** QQ 在不在（按进程名） */
export async function isQQRunning(imageName = 'QQ.exe') {
  const r = await runFile('tasklist.exe', ['/FI', `IMAGENAME eq ${imageName}`, '/NH'], { timeoutMs: 10000 })
  if (r.code !== 0) return { ok: false, running: false, note: r.stderr.trim().slice(0, 200) }
  return { ok: true, running: r.stdout.toLowerCase().includes(imageName.toLowerCase()) }
}

/** SnowLuma 在不在：命令行里带 SnowLuma\app\index.mjs 的 node 进程
 *  注意：必须同时匹配 index.mjs 并排除自己 —— 插件本身可能就跑在
 *  在 SnowLuma 自带的 node.exe 上跑时，只按 SnowLuma 匹配会把自己算成她。
 */
export async function findSnowluma(processMarker = 'SnowLuma', scriptMarker = 'index.mjs') {
  const cmd = [
    '(Get-CimInstance Win32_Process -Filter "Name=\'node.exe\'"',
    `| Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*${processMarker}*' -and $_.CommandLine -like '*${scriptMarker}*' }`,
    '| Select-Object -First 1 -ExpandProperty ProcessId)',
  ].join(' ')
  const r = await runFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { timeoutMs: 20000 })
  if (r.code !== 0) return { ok: false, running: false, pid: null, note: r.stderr.trim().slice(0, 200) }
  const pid = Number(String(r.stdout).trim())
  if (Number.isFinite(pid) && pid > 0) return { ok: true, running: true, pid }
  return { ok: true, running: false, pid: null }
}

/** 端口通不通（TCP 三次握手，不发协议数据） */
export function checkPort(host, port, timeoutMs = 1500) {
  return new Promise((resolve) => {
    let settled = false
    const done = (v) => {
      if (settled) return
      settled = true
      try {
        socket.destroy()
      } catch {
        /* 忽略 */
      }
      resolve(v)
    }
    const socket = net.connect({ host, port })
    socket.setTimeout(Math.max(300, timeoutMs))
    socket.on('connect', () => done(true))
    socket.on('timeout', () => done(false))
    socket.on('error', () => done(false))
  })
}

/** 结束一个进程（用于重启 SnowLuma） */
export async function killPid(pid) {
  if (!Number.isFinite(Number(pid)) || Number(pid) <= 0) return { ok: false, error: 'pid 不合法' }
  const r = await runFile('taskkill.exe', ['/PID', String(pid), '/F', '/T'], { timeoutMs: 15000 })
  return { ok: r.code === 0, note: (r.stdout + r.stderr).trim().slice(0, 200) }
}

/** 某个本地端口上有几条已建立连接（看桥接有没有真的连上） */
export async function establishedCount(port) {
  const cmd = `(Get-NetTCPConnection -LocalPort ${Number(port)} -State Established -ErrorAction SilentlyContinue | Measure-Object).Count`
  const r = await runFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { timeoutMs: 20000 })
  if (r.code !== 0) return { ok: false, count: 0, note: r.stderr.trim().slice(0, 200) }
  const n = Number(String(r.stdout).trim())
  const count = Number.isFinite(n) && n > 0 ? n : 0
  return { ok: true, count }
}

// ---------------------------------------------------------------- 通用目标探针

/** 按镜像名看进程在不在（QQ.exe、WeChat.exe 这类） */
export async function processRunning(image) {
  const name = String(image || '').trim()
  if (!name) return { ok: false, alive: false, note: '没填进程名' }
  const r = await runFile('tasklist.exe', ['/FI', `IMAGENAME eq ${name}`, '/NH'], { timeoutMs: 10000 })
  if (r.code !== 0) return { ok: false, alive: false, note: r.stderr.trim().slice(0, 200) }
  return { ok: true, alive: r.stdout.toLowerCase().includes(name.toLowerCase()), pid: null }
}

/** 按命令行片段找一个进程（node 起的服务都靠这个） */
export async function findProcessByCmdline(marker, script = '') {
  const m = String(marker || '').replace(/'/g, "''")
  const s = String(script || '').replace(/'/g, "''")
  if (!m) return { ok: false, alive: false, pid: null, note: '没填命令行标记' }
  const cond = [`$_.ProcessId -ne $PID`, `$_.CommandLine -like '*${m}*'`]
  if (s) cond.push(`$_.CommandLine -like '*${s}*'`)
  const cmd = [
    '(Get-CimInstance Win32_Process',
    `| Where-Object { ${cond.join(' -and ')} }`,
    '| Select-Object -First 1 -ExpandProperty ProcessId)',
  ].join(' ')
  const r = await runFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { timeoutMs: 20000 })
  if (r.code !== 0) return { ok: false, alive: false, pid: null, note: r.stderr.trim().slice(0, 200) }
  const pid = Number(String(r.stdout).trim())
  if (Number.isFinite(pid) && pid > 0) return { ok: true, alive: true, pid }
  return { ok: true, alive: false, pid: null }
}

/** GET 一个地址，2xx/3xx 算活着。不读 body，拿完状态码就断。 */
export function probeHttp(url, timeoutMs = 5000) {
  return new Promise((resolve) => {
    let done = false
    const finish = (v) => {
      if (done) return
      done = true
      resolve(v)
    }
    let target
    try {
      target = new URL(String(url || ''))
    } catch {
      return finish({ ok: false, alive: false, note: '地址不合法' })
    }
    const lib = target.protocol === 'https:' ? https : http
    let req
    try {
      req = lib.get(target, (res) => {
        const code = res.statusCode || 0
        res.resume()
        finish({ ok: true, alive: code >= 200 && code < 400, code })
      })
    } catch (error) {
      return finish({ ok: false, alive: false, note: String(error?.message ?? error) })
    }
    req.setTimeout?.(Math.max(500, timeoutMs), () => {
      try {
        req.destroy()
      } catch {
        /* 忽略 */
      }
      finish({ ok: false, alive: false, note: '超时' })
    })
    req.on('error', (error) => finish({ ok: false, alive: false, note: String(error?.message ?? error) }))
  })
}

/** 跑一条命令，退出码 0 算活着 */
export async function probeCommand(cmd, timeoutMs = 8000) {
  const c = String(cmd || '').trim()
  if (!c) return { ok: false, alive: false, note: '没填命令' }
  const r = await runFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', c], { timeoutMs })
  return { ok: true, alive: r.code === 0, code: r.code, note: (r.stderr || '').trim().slice(0, 160) }
}

/**
 * 按目标自己的配置探活。
 * 返回 { alive, note, pid? }，永远不抛。
 */
export async function probeTarget(target) {
  const c = (target && target.check) || {}
  try {
    if (c.kind === 'port') {
      if (!c.port) return { alive: false, note: '没填端口' }
      const alive = await checkPort(c.host || '127.0.0.1', Number(c.port))
      return { alive, note: alive ? '端口在监听' : `${c.host || '127.0.0.1'}:${c.port} 没监听` }
    }
    if (c.kind === 'process') {
      const r = await processRunning(c.image)
      return { alive: !!r.alive, note: r.alive ? '进程在跑' : `${c.image || '?'} 没在跑` }
    }
    if (c.kind === 'cmdline') {
      const r = await findProcessByCmdline(c.marker, c.script)
      return { alive: !!r.alive, pid: r.pid ?? null, note: r.alive ? `进程在跑（pid ${r.pid}）` : '没找到对应进程' }
    }
    if (c.kind === 'http') {
      const r = await probeHttp(c.url, c.timeoutMs || 5000)
      return { alive: !!r.alive, note: r.alive ? `HTTP ${r.code}` : r.note || '请求失败' }
    }
    if (c.kind === 'command') {
      const r = await probeCommand(c.cmd, c.timeoutMs || 8000)
      return { alive: !!r.alive, note: r.alive ? '命令退出码 0' : `退出码 ${r.code}${r.note ? '：' + r.note : ''}` }
    }
    return { alive: false, note: `不认识的探活方式：${c.kind}` }
  } catch (error) {
    return { alive: false, note: String(error?.message ?? error) }
  }
}

/** 按目标配置把它拉起来 */
export async function startTarget(target) {
  const s = (target && target.start) || {}
  try {
    if (s.kind === 'spawn') {
      if (!s.exe) return { ok: false, error: '没填可执行文件路径' }
      return startDetached(s.exe, Array.isArray(s.args) ? s.args : [], { cwd: s.cwd || undefined })
    }
    if (s.kind === 'shell') {
      const cmd = String(s.cmd || '').trim()
      if (!cmd) return { ok: false, error: '没填启动命令' }
      return startDetached('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', cmd])
    }
    return { ok: false, error: '这个目标没配拉起方式（只监控）' }
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) }
  }
}

/** 按目标配置把它停掉（重启前用） */
export async function stopTarget(target) {
  const s = (target && target.stop) || {}
  try {
    if (s.kind === 'process') {
      if (!s.image) return { ok: false, error: '没填进程名' }
      const r = await runFile('taskkill.exe', ['/IM', s.image, '/F', '/T'], { timeoutMs: 15000 })
      return { ok: r.code === 0, note: (r.stdout + r.stderr).trim().slice(0, 160) }
    }
    if (s.kind === 'cmdline') {
      const found = await findProcessByCmdline(s.marker, s.script)
      if (!found.alive || !found.pid) return { ok: true, note: '本来就没在跑' }
      return killPid(found.pid)
    }
    return { ok: true, note: '没配停止方式，跳过' }
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) }
  }
}

