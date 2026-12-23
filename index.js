/**
 * dsh-watchtower-cj —— 守护塔
 * ============================================================================
 * 把原来散在桌面 bat / PowerShell / Windows 计划任务里的三件事收进一个插件：
 *
 *   1) 自动备份：到点跑 maintenance.py daily / weekly（不再靠计划任务）
 *   2) 自愈：按你自己配的「守护目标」逐个探活，掉了按目标自己的方式拉起来
 *   3) 面板：设置 → 守护塔，加/改/删目标，看状态、手动触发
 *
 * 为什么改成「目标列表」：
 *   以前写死了 SnowLuma 端口 + QQ 进程两件事，可每个人让 DS 说话的路子不一样 ——
 *   有人用 SnowLuma 挂 NapCat，有人直接用 NapCat，有人走微信，有人自己写了个 HTTP 桥。
 *   现在每个目标自己说明：查什么（端口/进程/命令行/HTTP/命令）、掉了怎么拉、
 *   要不要拉、冷却多久。加目标不用改代码。
 *
 * 实话实说它的短板：插件活在 DS 进程里，DS 一崩它也就停了。
 * 所以「DS 挂了也要备份」这种场景，理论上还得配合计划任务；本插件只保证
 * DS 活着的时候一切自动、且不用再点任何桌面脚本。
 * ============================================================================
 */
import { join, dirname } from 'node:path'
import { homedir } from 'node:os'
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import {
  runFile,
  startDetached,
  probeTarget,
  startTarget,
  stopTarget,
  establishedCount,
} from './lib/probe.js'
import { dueDaily, dueWeekly, clockText } from './lib/schedule.js'
import { createTrustFence } from './lib/trust-fence.js'
import {
  defaultTargets,
  normalizeTarget,
  migrateLegacy,
  presets,
  describeTarget,
  newId,
} from './lib/targets.js'

export const name = 'dsh-watchtower-cj'

const TICK_MS = 30_000

// 默认值一律按「当前用户主目录」推导，包里不写死任何人的绝对路径。
const HOME = process.env.USERPROFILE || process.env.HOME || homedir()

const DEFAULTS = {
  enabled: true,
  guard: {
    enabled: true,
    intervalSec: 120,
    bridgePort: 8643,
  },
  targets: defaultTargets(HOME),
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

/** 从一层配置里取出目标列表：新格式优先，老格式负责翻译，都没有就返回 null */
function targetsOfLayer(layer) {
  if (!isObj(layer)) return null
  if (Array.isArray(layer.targets)) return layer.targets.map((t) => normalizeTarget(t))
  if (isObj(layer.guard) && (isObj(layer.guard.snowluma) || isObj(layer.guard.qq))) {
    return migrateLegacy(layer.guard, HOME)
  }
  return null
}

function mergeConfig(raw, overrides) {
  const cfg = JSON.parse(JSON.stringify(DEFAULTS))
  const layers = [raw, overrides]
  for (const layer of layers) {
    if (!isObj(layer)) continue
    for (const [k, v] of Object.entries(layer)) {
      if (k === 'targets') continue
      if (isObj(v) && isObj(cfg[k])) cfg[k] = { ...cfg[k], ...v }
      else if (v !== undefined) cfg[k] = v
    }
  }
  cfg.guard = { ...DEFAULTS.guard, ...(cfg.guard || {}) }
  delete cfg.guard.snowluma
  delete cfg.guard.qq
  cfg.backup = { ...DEFAULTS.backup, ...(cfg.backup || {}) }
  cfg.guard.intervalSec = Math.max(30, Number(cfg.guard.intervalSec) || 120)
  cfg.backup.timeoutSec = Math.max(60, Number(cfg.backup.timeoutSec) || 900)

  // 目标：面板存的优先，其次 cordis 配置，最后默认两条
  const merged = targetsOfLayer(overrides) || targetsOfLayer(raw) || defaultTargets(HOME)
  cfg.targets = merged.map((t) => normalizeTarget(t))
  return cfg
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms).unref?.())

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
    guard: { at: 0, bridge: 0, bridgeOk: true },
    targets: {},
    counters: {},
    cooldown: {},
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
        if (isObj(saved.targets)) state.targets = saved.targets
        if (isObj(saved.counters)) state.counters = saved.counters
        if (isObj(saved.cooldown)) state.cooldown = saved.cooldown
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
      // 2026-12-22 修：本机删除动作会被转进回收站，原来「写 .tmp 再 rename 覆盖」
      //   等于每次存盘都往回收站扔一份旧状态。改成原地覆盖写，不产生临时文件。
      writeFileSync(stateFile, JSON.stringify(state, null, 2), 'utf8')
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

  const findTarget = (id) => cfg.targets.find((t) => t.id === id) || null

  function cooldownLeft(t) {
    const last = Number(state.cooldown?.[t.id] || 0)
    const left = (t.cooldownSec || 600) * 1000 - (Date.now() - last)
    return left > 0 ? Math.ceil(left / 1000) : 0
  }

  /** 重启一个目标：先按它自己的停止方式停掉，再按启动方式拉起来 */
  async function restartTarget(t, reason) {
    const left = cooldownLeft(t)
    if (left > 0) {
      pushLog(`${t.name} 需要重启（${reason}），但还在冷却，${left}s 后再试`)
      return { ok: false, note: `冷却中 ${left}s` }
    }
    if (t.stop && t.stop.kind !== 'none') {
      const stopped = await stopTarget(t)
      if (stopped.ok === false) pushLog(`${t.name} 停止时出岔子：${stopped.error || stopped.note || '未知'}`)
      await sleep(2000)
    }
    const started = await startTarget(t)
    state.cooldown = { ...(state.cooldown || {}), [t.id]: Date.now() }
    if (started.ok) {
      state.counters[t.id] = (state.counters[t.id] || 0) + 1
      pushLog(`${t.name} 已拉起（${reason}），pid=${started.pid ?? '?'}`)
      return { ok: true, pid: started.pid ?? null }
    }
    pushLog(`${t.name} 拉起失败（${reason}）：${started.error}`)
    return { ok: false, error: started.error }
  }

  async function runGuard(reason = 'tick') {
    if (guardBusy) return { skipped: 'busy' }
    guardBusy = true
    try {
      const now = Date.now()
      const results = {}
      for (const t of cfg.targets) {
        if (!t.enabled) {
          results[t.id] = { alive: null, note: '已停用，不体检', at: now }
          continue
        }
        const r = await probeTarget(t)
        results[t.id] = { alive: !!r.alive, note: r.note, at: now }

        if (!r.alive && t.autoStart && cfg.guard.enabled) {
          if (cooldownLeft(t) > 0) {
            results[t.id].note = `${r.note}（冷却中，不重复拉起）`
          } else {
            await restartTarget(t, `${r.note}`)
          }
        }
      }
      state.targets = results

      // 桥接连接数仍然看一眼：它说明「协议端有没有真的连到 DS」
      const bridge = await establishedCount(cfg.guard.bridgePort)
      state.guard = { at: now, bridge: bridge.count, bridgeOk: bridge.ok }
      save()
      return { ok: true, targets: results }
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
      `守护塔已启动：${cfg.targets.length} 个目标，体检每 ${cfg.guard.intervalSec}s，日备份 ${cfg.backup.dailyAt}，周备份 周${cfg.backup.weeklyDow} ${cfg.backup.weeklyAt}`,
    )
    return () => {
      clearInterval(timer)
      clearTimeout(first)
    }
  }, 'watchtower: loop')

  // ---------------------------------------------------------------- 面板接口
  const targetView = (t) => {
    const s = (state.targets || {})[t.id] || {}
    return {
      ...t,
      describe: describeTarget(t),
      status: { alive: s.alive ?? null, note: s.note || '', at: s.at || 0 },
      count: Number(state.counters?.[t.id] || 0),
      cooldownLeft: cooldownLeft(t),
    }
  }

  const viewOf = () => ({
    enabled: cfg.enabled,
    guard: {
      enabled: cfg.guard.enabled,
      intervalSec: cfg.guard.intervalSec,
      bridgePort: cfg.guard.bridgePort,
      bridge: state.guard.bridge || 0,
      bridgeOk: state.guard.bridgeOk !== false,
      at: state.guard.at || 0,
    },
    targets: cfg.targets.map(targetView),
    presets: presets(HOME),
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
    log: state.log.slice(-60),
    now: Date.now(),
  })

  const writeOverrides = () => {
    state.overrides = { ...(state.overrides || {}) }
    state.overrides.targets = cfg.targets.map((t) => ({ ...t }))
    state.overrides.guard = {
      enabled: cfg.guard.enabled,
      intervalSec: cfg.guard.intervalSec,
      bridgePort: cfg.guard.bridgePort,
    }
    state.overrides.backup = {
      enabled: cfg.backup.enabled,
      snapshot: cfg.backup.snapshot,
      dailyAt: cfg.backup.dailyAt,
      weeklyDow: cfg.backup.weeklyDow,
      weeklyAt: cfg.backup.weeklyAt,
    }
    save()
  }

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

      // 前缀故意不用 /api：DS 的 Connection 把 /api/* 当自己的 RPC 地盘，
      // 裸路由塞进去会被 shared handler 抢先处理，永远 404。
      route('/watchtower/state', async (req, res) => {
        try {
          if (req.method !== 'GET') return reply(res, 405, { error: 'method not allowed' })
          return reply(res, 200, viewOf())
        } catch (error) {
          return reply(res, 500, { error: error?.message ?? String(error) })
        }
      })

      route('/watchtower/config', async (req, res) => {
        try {
          if (req.method !== 'POST') return reply(res, 405, { error: 'method not allowed' })
          const body = await bodyOf(req)

          // ---- 整表替换 / 单个增改 / 删除
          if (Array.isArray(body.targets)) {
            cfg.targets = body.targets.map((t) => normalizeTarget(t))
          }
          if (isObj(body.target)) {
            const next = normalizeTarget(body.target)
            const i = cfg.targets.findIndex((t) => t.id === next.id)
            if (i >= 0) cfg.targets[i] = next
            else cfg.targets.push(next)
          }
          if (body.removeTargetId) {
            cfg.targets = cfg.targets.filter((t) => t.id !== String(body.removeTargetId))
          }

          if (typeof body.enabled === 'boolean') cfg.enabled = body.enabled
          if (typeof body.guardEnabled === 'boolean') cfg.guard.enabled = body.guardEnabled
          if (typeof body.backupEnabled === 'boolean') cfg.backup.enabled = body.backupEnabled
          if (typeof body.snapshotEnabled === 'boolean') cfg.backup.snapshot = body.snapshotEnabled
          if (body.intervalSec !== undefined) {
            cfg.guard.intervalSec = Math.max(30, Number(body.intervalSec) || cfg.guard.intervalSec)
          }
          if (body.bridgePort !== undefined) {
            cfg.guard.bridgePort = Math.max(1, Math.min(65535, Number(body.bridgePort) || cfg.guard.bridgePort))
          }
          if (body.dailyAt !== undefined) cfg.backup.dailyAt = String(body.dailyAt)
          if (body.weeklyAt !== undefined) cfg.backup.weeklyAt = String(body.weeklyAt)
          if (body.weeklyDow !== undefined) {
            cfg.backup.weeklyDow = Math.min(6, Math.max(0, Number(body.weeklyDow) || 0))
          }

          writeOverrides()
          pushLog('面板改了设置')
          return reply(res, 200, viewOf())
        } catch (error) {
          return reply(res, 400, { error: error?.message ?? String(error) })
        }
      })

      route('/watchtower/action', async (req, res) => {
        try {
          if (req.method !== 'POST') return reply(res, 405, { error: 'method not allowed' })
          const body = await bodyOf(req)
          const type = String(body.type || '')
          const targetId = String(body.targetId || '')

          if (type === 'check') {
            const r = await runGuard('panel')
            return reply(res, 200, { ok: r.ok !== false, result: r, state: viewOf() })
          }
          if (type === 'backup') {
            const arg = body.arg === 'weekly' ? 'weekly' : 'daily'
            const r = await runBackup(arg)
            return reply(res, 200, { ok: r.ok, result: r, state: viewOf() })
          }

          const t = findTarget(targetId)
          if (['start', 'restart', 'stop', 'test'].includes(type)) {
            if (!t) return reply(res, 400, { error: `没有这个目标：${targetId}` })
            if (type === 'test') {
              const r = await probeTarget(t)
              return reply(res, 200, { ok: true, result: r, state: viewOf() })
            }
            if (type === 'start') {
              const r = await startTarget(t)
              if (r.ok) {
                state.counters[t.id] = (state.counters[t.id] || 0) + 1
                pushLog(`${t.name} 手动拉起，pid=${r.pid ?? '?'}`)
              } else {
                pushLog(`${t.name} 手动拉起失败：${r.error}`)
              }
              save()
              return reply(res, 200, { ok: !!r.ok, result: r, state: viewOf() })
            }
            if (type === 'restart') {
              const r = await restartTarget(t, '面板手动')
              save()
              return reply(res, 200, { ok: !!r.ok, result: r, state: viewOf() })
            }
            if (type === 'stop') {
              const r = await stopTarget(t)
              pushLog(`${t.name} 手动停止：${r.ok ? '已停' : r.error || '失败'}`)
              save()
              return reply(res, 200, { ok: !!r.ok, result: r, state: viewOf() })
            }
          }

          return reply(res, 400, { error: `不认识的动作：${type}` })
        } catch (error) {
          return reply(res, 400, { error: error?.message ?? String(error) })
        }
      })

      log('info', '面板接口已注册：/watchtower/*')
    })
  } catch (error) {
    log('warn', `面板接口注册失败：${error?.message ?? error}`)
  }
}

/** 给自测用：暴露纯函数 */
export const __internals = { mergeConfig, DEFAULTS, normalizeTarget, migrateLegacy, describeTarget, presets, newId }
