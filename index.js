/**
 * dsh-watchtower-cj —— 守护塔
 * ============================================================================
 * 把原来散在桌面 bat / PowerShell / Windows 计划任务里的三件事收进一个插件：
 *
 *   1) 自动备份：到点跑 maintenance.py daily / weekly（不再靠计划任务）
 *   2) 自愈：QQ、SnowLuma、OneBot 端口定时体检；SnowLuma 掉线自动重启
 *      （QQ 默认只报告不自动弹，会弹登录框，容易吓人，可在面板里打开）
 *   3) 面板：设置 → 守护塔，看状态、开关、手动触发
 *
 * 实话实说它的短板：插件活在 DS 进程里，DS 一崩它也就停了。
 * 所以「DS 挂了也要备份」这种场景，理论上还得配合计划任务；本插件只保证
 * DS 活着的时候一切自动、且不用再点任何桌面脚本。
 * ============================================================================
 */
import { join, dirname } from 'node:path'
import { homedir } from 'node:os'
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { runFile, startDetached, isQQRunning, findSnowluma, checkPort, killPid, establishedCount } from './lib/probe.js'
import { dueDaily, dueWeekly, clockText } from './lib/schedule.js'
import { createTrustFence } from './lib/trust-fence.js'

export const name = 'dsh-watchtower-cj'

const TICK_MS = 30_000
const RESTART_COOLDOWN_MS = 10 * 60_000

// 默认值一律按「当前用户主目录」推导，包里不写死任何人的绝对路径。
const HOME = process.env.USERPROFILE || process.env.HOME || homedir()

const DEFAULTS = {
  enabled: true,
  guard: {
    enabled: true,
    intervalSec: 120,
    // QQ 可执行文件路径留空：需要自动拉起 QQ 时在配置里填自己的路径
    qq: { enabled: false, exe: '' },
    snowluma: {
      enabled: true,
      dir: join(HOME, 'SnowLuma', 'app'),
      nodeExe: join(HOME, 'SnowLuma', 'app', 'node.exe'),
      port: 5099,
    },
    bridgePort: 8643,
  },
  backup: {
    enabled: true,
    dailyAt: '04:00',
    weeklyDow: 0,
    weeklyAt: '04:30',
    python: join(HOME, '.dsh', 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'python', 'python.exe'),
    // 备份脚本路径必须自己填（不同人的 maintenance.py 位置不一样）；留空则跳过备份
    maintenance: '',
    timeoutSec: 900,
    // daily 只做巡检/镜像/冷热分区，不写 mind_graph 快照；跑完 daily 后再调一次
    // maintenance.py backup 才是真备份。留 false 表示只跑维护、不存快照。
    snapshot: true,
    snapshotTimeoutSec: 180,
  },
  logLimit: 80,
}

function isObj(v) {
  return v && typeof v === 'object' && !Array.isArray(v)
}

function mergeConfig(raw, overrides) {
  const cfg = JSON.parse(JSON.stringify(DEFAULTS))
  const layers = [raw, overrides]
  for (const layer of layers) {
    if (!isObj(layer)) continue
    for (const [k, v] of Object.entries(layer)) {
      if (isObj(v) && isObj(cfg[k])) cfg[k] = { ...cfg[k], ...v }
      else if (v !== undefined) cfg[k] = v
    }
  }
  cfg.guard = { ...DEFAULTS.guard, ...(cfg.guard || {}) }
  cfg.guard.qq = { ...DEFAULTS.guard.qq, ...(cfg.guard.qq || {}) }
  cfg.guard.snowluma = { ...DEFAULTS.guard.snowluma, ...(cfg.guard.snowluma || {}) }
  cfg.backup = { ...DEFAULTS.backup, ...(cfg.backup || {}) }
  cfg.guard.intervalSec = Math.max(30, Number(cfg.guard.intervalSec) || 120)
  cfg.backup.timeoutSec = Math.max(60, Number(cfg.backup.timeoutSec) || 900)
  return cfg
}

export function apply(ctx, rawConfig) {
  const logger = ctx?.logger
  const log = (level, message) => {
    try {
      if (level === 'warn') logger?.warn?.(`[watchtower] ${message}`)
      else logger?.info?.(`[watchtower] ${message}`)
    } catch {
      /* 忽略 */
    }
  }

  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  const stateFile = join(home, 'dsh-watchtower-cj.json')

  const state = {
    overrides: {},
    dailyLast: 0,
    weeklyLast: 0,
    guard: { at: 0, qq: false, snowluma: false, bridge: 0, bridgeOk: true, qqOk: true },
    counters: { snowluma: 0, qq: 0, backup: 0 },
    cooldown: { snowluma: 0, qq: 0 },
    backup: { lastAt: 0, lastArg: '', lastOk: null, lastNote: '' },
    log: [],
  }

  try {
    if (existsSync(stateFile)) {
      const saved = JSON.parse(readFileSync(stateFile, 'utf8'))
      if (isObj(saved)) {
        if (isObj(saved.overrides)) state.overrides = saved.overrides
        if (Number.isFinite(saved.dailyLast)) state.dailyLast = saved.dailyLast
        if (Number.isFinite(saved.weeklyLast)) state.weeklyLast = saved.weeklyLast
        if (isObj(saved.guard)) state.guard = { ...state.guard, ...saved.guard }
        if (isObj(saved.counters)) state.counters = { ...state.counters, ...saved.counters }
        if (isObj(saved.backup)) state.backup = { ...state.backup, ...saved.backup }
        if (Array.isArray(saved.log)) state.log = saved.log.slice(-200)
      }
    }
  } catch (error) {
    log('warn', `状态读取失败，按默认开始：${error?.message ?? error}`)
  }

  const cfg = mergeConfig(rawConfig, state.overrides)

  let saveTimer = null
  const saveNow = () => {
    try {
      mkdirSync(home, { recursive: true })
      const tmp = `${stateFile}.tmp`
      writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8')
      renameSync(tmp, stateFile)
    } catch (error) {
      log('warn', `状态写盘失败：${error?.message ?? error}`)
    }
  }
  const save = () => {
    if (saveTimer) return
    saveTimer = setTimeout(() => {
      saveTimer = null
      saveNow()
    }, 1500)
    saveTimer.unref?.()
  }

  const pushLog = (text) => {
    const line = `${clockText(Date.now())} ${text}`
    state.log.push(line)
    if (state.log.length > cfg.logLimit) state.log = state.log.slice(-cfg.logLimit)
    save()
  }

  // ---------------------------------------------------------------- 自愈
  let guardBusy = false

  const cooldownFree = (key) => Date.now() - (state.cooldown[key] || 0) > RESTART_COOLDOWN_MS

  async function restartSnowluma(reason) {
    if (!cooldownFree('snowluma')) {
      pushLog(`SnowLuma 需要重启（${reason}），但 10 分钟内已经重启过，先等`)
      return { ok: false, note: '冷却中' }
    }
    const found = await findSnowluma('SnowLuma')
    if (found.running && found.pid) {
      await killPid(found.pid)
      await new Promise((r) => setTimeout(r, 2500))
    }
    const started = startDetached(cfg.guard.snowluma.nodeExe, ['index.mjs'], { cwd: cfg.guard.snowluma.dir })
    state.cooldown.snowluma = Date.now()
    if (started.ok) {
      state.counters.snowluma = (state.counters.snowluma || 0) + 1
      pushLog(`SnowLuma 已重启（${reason}），pid=${started.pid ?? '?'}`)
      return { ok: true, pid: started.pid ?? null }
    }
    pushLog(`SnowLuma 启动失败（${reason}）：${started.error}`)
    return { ok: false, error: started.error }
  }

  async function startQQ() {
    if (!cfg.guard.qq.exe) return { ok: false, note: '没配置 QQ.exe 路径，跳过' }
    if (!cooldownFree('qq')) return { ok: false, note: '冷却中' }
    const started = startDetached(cfg.guard.qq.exe, [])
    state.cooldown.qq = Date.now()
    if (started.ok) {
      state.counters.qq = (state.counters.qq || 0) + 1
      pushLog(`QQ 已拉起，pid=${started.pid ?? '?'}`)
      return { ok: true, pid: started.pid ?? null }
    }
    pushLog(`QQ 启动失败：${started.error}`)
    return { ok: false, error: started.error }
  }

  async function runGuard(reason = 'tick') {
    if (guardBusy) return { skipped: 'busy' }
    guardBusy = true
    try {
      const qq = await isQQRunning()
      // SnowLuma 活着 = 它的 WebUI 端口 5099 在监听（比按进程名判断可靠，自己起的也能认出来）
      const snowlumaPort = Number(cfg.guard.snowluma.port) || 5099
      const slAlive = await checkPort('127.0.0.1', snowlumaPort)
      // 桥接 = DSH 这边 8643 上有没有已建立连接（SnowLuma 作为客户端连过来）
      const bridge = await establishedCount(cfg.guard.bridgePort)
      state.guard = {
        at: Date.now(),
        qq: qq.running,
        snowluma: slAlive,
        bridge: bridge.count,
        bridgeOk: bridge.ok,
        qqOk: qq.ok,
      }

      if (cfg.guard.enabled) {
        if (cfg.guard.snowluma.enabled && !slAlive) {
          await restartSnowluma(`${snowlumaPort} 没在监听`)
        }
        if (cfg.guard.qq.enabled && !qq.running) await startQQ()
      }
      save()
      return { ok: true, guard: state.guard }
    } catch (error) {
      log('warn', `体检失败：${error?.message ?? error}`)
      return { ok: false, error: String(error?.message ?? error) }
    } finally {
      guardBusy = false
    }
  }

  // ---------------------------------------------------------------- 备份
  let backupBusy = false

  async function runBackup(arg) {
    if (!cfg.backup.maintenance) {
      pushLog('没配置 maintenance 脚本路径，跳过备份')
      return { ok: false, note: 'no-maintenance-script' }
    }
    if (backupBusy) {
      pushLog(`已经在跑备份（${arg}），这次跳过`)
      return { ok: false, note: 'busy' }
    }
    backupBusy = true
    try {
      pushLog(`开始备份：${arg}`)
      const r = await runFile(cfg.backup.python, [cfg.backup.maintenance, arg], {
        timeoutMs: cfg.backup.timeoutSec * 1000,
        cwd: dirname(cfg.backup.maintenance),
      })
      const ok = r.code === 0
      let note = (r.stdout + r.stderr).trim()
      let snapOk = null
      if (ok && arg === 'daily' && cfg.backup.snapshot !== false) {
        pushLog('开始生成记忆快照：backup')
        const s = await runFile(cfg.backup.python, [cfg.backup.maintenance, 'backup'], {
          timeoutMs: Math.max(30, Number(cfg.backup.snapshotTimeoutSec) || 180) * 1000,
          cwd: dirname(cfg.backup.maintenance),
        })
        snapOk = s.code === 0
        const sn = (s.stdout + s.stderr).trim()
        if (sn) note = `${note}\n${sn}`.trim()
        pushLog(snapOk ? '记忆快照已生成（backup）' : `记忆快照失败（退出码 ${s.code}）`)
      }
      state.backup = {
        lastAt: Date.now(),
        lastArg: arg,
        lastOk: ok,
        lastSnapOk: snapOk,
        lastNote: note.slice(-600),
      }
      state.counters.backup = (state.counters.backup || 0) + 1
      if (arg === 'daily') state.dailyLast = Date.now()
      if (arg === 'weekly') state.weeklyLast = Date.now()
      pushLog(ok ? `备份完成：${arg}` : `备份失败：${arg}（退出码 ${r.code}）`)
      return { ok, code: r.code, note: state.backup.lastNote }
    } catch (error) {
      pushLog(`备份异常：${arg} —— ${error?.message ?? error}`)
      return { ok: false, error: String(error?.message ?? error) }
    } finally {
      backupBusy = false
      save()
    }
  }

  function backupDue(now) {
    if (!cfg.backup.enabled) return null
    if (dueDaily(now, cfg.backup.dailyAt, state.dailyLast)) return 'daily'
    if (dueWeekly(now, cfg.backup.weeklyDow, cfg.backup.weeklyAt, state.weeklyLast)) return 'weekly'
    return null
  }

  // ---------------------------------------------------------------- 主循环
  let lastGuardAt = 0
  ctx.effect(() => {
    if (!cfg.enabled) {
      log('info', 'enabled=false，守护塔不启动')
      return () => {}
    }
    const tick = () => {
      const now = Date.now()
      if (cfg.guard.enabled && now - lastGuardAt >= cfg.guard.intervalSec * 1000) {
        lastGuardAt = now
        void runGuard('tick')
      }
      const arg = backupDue(now)
      if (arg) void runBackup(arg)
    }
    const timer = setInterval(tick, TICK_MS)
    timer.unref?.()
    // 启动后 20 秒先体检一次，别一上来就抢资源
    const first = setTimeout(tick, 20_000)
    first.unref?.()
    log(
      'info',
      `守护塔已启动：体检每 ${cfg.guard.intervalSec}s，日备份 ${cfg.backup.dailyAt}，周备份 周${cfg.backup.weeklyDow} ${cfg.backup.weeklyAt}`,
    )
    return () => {
      clearInterval(timer)
      clearTimeout(first)
    }
  }, 'watchtower: loop')

  // ---------------------------------------------------------------- 面板接口
  const viewOf = () => ({
    enabled: cfg.enabled,
    guard: {
      enabled: cfg.guard.enabled,
      intervalSec: cfg.guard.intervalSec,
      qqAuto: cfg.guard.qq.enabled,
      snowlumaAuto: cfg.guard.snowluma.enabled,
      snowlumaPort: cfg.guard.snowluma.port,
      bridgePort: cfg.guard.bridgePort,
      status: state.guard,
      counters: state.counters,
      cooldown: state.cooldown,
    },
    backup: {
      enabled: cfg.backup.enabled,
      snapshot: cfg.backup.snapshot !== false,
      dailyAt: cfg.backup.dailyAt,
      weeklyDow: cfg.backup.weeklyDow,
      weeklyAt: cfg.backup.weeklyAt,
      last: state.backup,
      dailyLast: state.dailyLast,
      weeklyLast: state.weeklyLast,
    },
    log: state.log.slice(-40),
    now: Date.now(),
  })

  try {
    if (typeof ctx.inject !== 'function') throw new Error('没有 inject 服务')
    ctx.inject(['webServer', 'connection'], (webCtx) => {
      const reply = (res, code, obj) => {
        res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify(obj))
      }
      const bodyOf = async (req) => {
        const chunks = []
        for await (const chunk of req) chunks.push(chunk)
        const text = Buffer.concat(chunks).toString('utf8')
        return text ? JSON.parse(text) : {}
      }
      const rejected = createTrustFence(webCtx, { reply })
      const route = (path, handler) => {
        const guarded = async (req, res) => {
          if (rejected(req, res)) return
          return handler(req, res)
        }
        const dispose = webCtx.webServer.register({ kind: 'exact', path, handler: guarded })
        webCtx.effect(() => dispose, `watchtower route ${path}`)
      }

      route('/api/watchtower/state', async (req, res) => {
        try {
          if (req.method !== 'GET') return reply(res, 405, { error: 'method not allowed' })
          return reply(res, 200, viewOf())
        } catch (error) {
          return reply(res, 500, { error: error?.message ?? String(error) })
        }
      })

      route('/api/watchtower/config', async (req, res) => {
        try {
          if (req.method !== 'POST') return reply(res, 405, { error: 'method not allowed' })
          const body = await bodyOf(req)
          const o = { ...(state.overrides || {}) }
          o.guard = { ...(o.guard || {}) }
          o.backup = { ...(o.backup || {}) }
          if (typeof body.guardEnabled === 'boolean') {
            cfg.guard.enabled = body.guardEnabled
            o.guard.enabled = body.guardEnabled
          }
          if (typeof body.backupEnabled === 'boolean') {
            cfg.backup.enabled = body.backupEnabled
            o.backup.enabled = body.backupEnabled
          }
          if (typeof body.snapshotEnabled === 'boolean') {
            cfg.backup.snapshot = body.snapshotEnabled
            o.backup.snapshot = body.snapshotEnabled
          }
          if (typeof body.qqAuto === 'boolean') {
            cfg.guard.qq = { ...cfg.guard.qq, enabled: body.qqAuto }
            o.guard.qq = { ...(o.guard.qq || {}), enabled: body.qqAuto }
          }
          if (typeof body.snowlumaAuto === 'boolean') {
            cfg.guard.snowluma = { ...cfg.guard.snowluma, enabled: body.snowlumaAuto }
            o.guard.snowluma = { ...(o.guard.snowluma || {}), enabled: body.snowlumaAuto }
          }
          if (body.intervalSec !== undefined) {
            const v = Math.max(30, Number(body.intervalSec) || cfg.guard.intervalSec)
            cfg.guard.intervalSec = v
            o.guard.intervalSec = v
          }
          if (body.dailyAt !== undefined) {
            cfg.backup.dailyAt = String(body.dailyAt)
            o.backup.dailyAt = cfg.backup.dailyAt
          }
          if (body.weeklyAt !== undefined) {
            cfg.backup.weeklyAt = String(body.weeklyAt)
            o.backup.weeklyAt = cfg.backup.weeklyAt
          }
          if (body.weeklyDow !== undefined) {
            const v = Math.min(6, Math.max(0, Number(body.weeklyDow) || 0))
            cfg.backup.weeklyDow = v
            o.backup.weeklyDow = v
          }
          state.overrides = o
          save()
          pushLog('面板改了设置')
          return reply(res, 200, viewOf())
        } catch (error) {
          return reply(res, 400, { error: error?.message ?? String(error) })
        }
      })

      route('/api/watchtower/action', async (req, res) => {
        try {
          if (req.method !== 'POST') return reply(res, 405, { error: 'method not allowed' })
          const body = await bodyOf(req)
          const type = String(body.type || '')
          if (type === 'check') {
            const r = await runGuard('panel')
            return reply(res, 200, { ok: r.ok !== false, result: r, state: viewOf() })
          }
          if (type === 'start-qq') {
            const r = await startQQ()
            return reply(res, 200, { ok: r.ok, result: r, state: viewOf() })
          }
          if (type === 'restart-snowluma') {
            const r = await restartSnowluma('面板手动')
            return reply(res, 200, { ok: r.ok, result: r, state: viewOf() })
          }
          if (type === 'backup') {
            const arg = body.arg === 'weekly' ? 'weekly' : 'daily'
            const r = await runBackup(arg)
            return reply(res, 200, { ok: r.ok, result: r, state: viewOf() })
          }
          return reply(res, 400, { error: `不认识的动作：${type}` })
        } catch (error) {
          return reply(res, 400, { error: error?.message ?? String(error) })
        }
      })

      log('info', '面板接口已注册：/api/watchtower/*')
    })
  } catch (error) {
    log('warn', `面板接口注册失败：${error?.message ?? error}`)
  }
}

/** 给自测用：暴露纯函数 */
export const __internals = { mergeConfig, DEFAULTS }
