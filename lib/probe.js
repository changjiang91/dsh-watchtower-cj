/**
 * 本机探测与启动：只做「问系统一句话」和「起一个进程」，不含业务判断。
 * 所有函数都不抛异常（出错就返回保守值），因为守护进程最怕自己先崩。
 */
import { spawn } from 'node:child_process'
import net from 'node:net'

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
