/**
 * 守护塔自测：纯逻辑（时间计算 + 目标归一化 + 旧配置迁移）+ 用假宿主跑一遍 apply 和三个接口。
 * 跑法：node tests/smoke.mjs
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dueDaily, dueWeekly, parseHHMM } from '../lib/schedule.js'

// 状态文件写到临时沙箱，别去动本机真实的 dsh-watchtower-cj.json
const sandbox = mkdtempSync(join(tmpdir(), 'watchtower-test-'))
process.env.DSH_HOME = sandbox

const { apply, __internals } = await import('../index.js')
const { normalizeTarget, migrateLegacy, describeTarget, presets } = __internals

let passed = 0
function ok(name, fn) {
  try {
    fn()
    passed += 1
    console.log('  ✓ ' + name)
  } catch (error) {
    console.error('  ✗ ' + name + ' —— ' + (error?.message ?? error))
    process.exitCode = 1
  }
}

console.log('时间计算')

const day = new Date(2026, 11, 18, 5, 30, 0) // 2026-12-18 05:30 本地

ok('HH:MM 合法', () => assert.deepEqual(parseHHMM('04:05'), { h: 4, m: 5 }))
ok('HH:MM 非法', () => assert.equal(parseHHMM('4点'), null))
ok('过了点又没跑过 → 该跑', () => assert.equal(dueDaily(day.getTime(), '04:00', 0), true))
ok('已经跑过 → 不再跑', () => assert.equal(dueDaily(day.getTime(), '04:00', day.getTime() - 60_000), false))
ok('还没到点 → 不跑', () => assert.equal(dueDaily(day.getTime(), '06:00', 0), false))
ok('昨天跑的不算今天跑过', () =>
  assert.equal(dueDaily(day.getTime(), '04:00', new Date(2026, 11, 17, 4, 10).getTime()), true))
ok('周任务只在指定星期触发', () =>
  assert.equal(dueWeekly(day.getTime(), 5, '04:00', 0), true)) // 2026-12-18 是周五
ok('周任务非当天不触发', () => assert.equal(dueWeekly(day.getTime(), 0, '04:00', 0), false))

console.log('目标归一化')

ok('不认识的探活方式退回 port', () => {
  const t = normalizeTarget({ name: 'x', check: { kind: 'what', port: 1 } })
  assert.equal(t.check.kind, 'port')
})
ok('不认识的拉起方式退回 none', () => {
  const t = normalizeTarget({ name: 'x', start: { kind: 'magic' } })
  assert.equal(t.start.kind, 'none')
})
ok('冷却时间被夹在 30 秒到 24 小时之间', () => {
  assert.equal(normalizeTarget({ cooldownSec: 1 }).cooldownSec, 30)
  assert.equal(normalizeTarget({ cooldownSec: 999999 }).cooldownSec, 86400)
})
ok('没给 id 会自动生成', () => {
  const a = normalizeTarget({ name: 'a' })
  const b = normalizeTarget({ name: 'b' })
  assert.ok(a.id && b.id && a.id !== b.id)
})
ok('端口被夹在合法范围', () => {
  assert.equal(normalizeTarget({ check: { port: 99999 } }).check.port, 65535)
})

console.log('旧配置迁移')

ok('老的 snowluma/qq 开关翻译成两个目标', () => {
  const list = migrateLegacy({ snowluma: { enabled: false, port: 5099 }, qq: { enabled: true, exe: 'C:/QQ/QQ.exe' } }, 'C:/Users/x')
  const sl = list.find((t) => t.id === 'snowluma')
  const qq = list.find((t) => t.id === 'qq')
  assert.equal(sl.enabled, false)
  assert.equal(sl.check.port, 5099)
  assert.equal(qq.autoStart, true)
  assert.equal(qq.start.exe, 'C:/QQ/QQ.exe')
})
ok('一句话摘要能说清查什么', () => {
  const s = describeTarget(normalizeTarget({ check: { kind: 'port', port: 5099 }, autoStart: false }))
  assert.ok(s.includes('5099'), s)
  assert.ok(s.includes('只报不拉'), s)
})
ok('预设里有微信和 NapCat', () => {
  const keys = presets('C:/Users/x').map((p) => p.key)
  assert.ok(keys.includes('wechat'))
  assert.ok(keys.includes('napcat'))
})

console.log('配置合并')

ok('嵌套配置补齐默认值', () => {
  const cfg = __internals.mergeConfig({ guard: { intervalSec: 10 }, backup: { dailyAt: '03:00' } }, {})
  assert.equal(cfg.guard.intervalSec, 30) // 下限 30
  assert.equal(cfg.backup.dailyAt, '03:00')
  assert.equal(cfg.guard.bridgePort, 8643)
  assert.equal(cfg.backup.timeoutSec, 900)
})
ok('默认带 SnowLuma 和 QQ 两个目标', () => {
  const cfg = __internals.mergeConfig({}, {})
  const ids = cfg.targets.map((t) => t.id)
  assert.ok(ids.includes('snowluma'))
  assert.ok(ids.includes('qq'))
})
ok('旧的 guard.snowluma 配置能被翻译', () => {
  const cfg = __internals.mergeConfig({ guard: { snowluma: { port: 6001 } } }, {})
  const sl = cfg.targets.find((t) => t.id === 'snowluma')
  assert.equal(sl.check.port, 6001)
})
ok('面板存的 targets 优先级最高', () => {
  const cfg = __internals.mergeConfig(
    { guard: { snowluma: { port: 6001 } } },
    { targets: [{ id: 'x', name: '我的桥', check: { kind: 'http', url: 'http://127.0.0.1:9/' } }] },
  )
  assert.equal(cfg.targets.length, 1)
  assert.equal(cfg.targets[0].id, 'x')
})

console.log('假宿主跑 apply + 接口')

const routes = new Map()
const logs = []
const webCtx = {
  webServer: {
    register({ path, handler }) {
      routes.set(path, handler)
      return () => routes.delete(path)
    },
  },
  effect(fn) {
    fn()
  },
  get(service) {
    if (service === 'connection') return { requestRejection: () => 0 }
    return undefined
  },
}
const ctx = {
  logger: { info: (m) => logs.push(['info', m]), warn: (m) => logs.push(['warn', m]) },
  effect(fn) {
    // 不让定时器真的跑起来：执行注册函数拿到 dispose 就丢掉
    const dispose = fn()
    if (typeof dispose === 'function') dispose()
  },
  inject(services, cb) {
    cb(webCtx)
  },
}

let applyError = null
try {
  apply(ctx, { enabled: false, guard: { enabled: false } })
} catch (error) {
  applyError = error
}
ok('apply 不抛异常', () => assert.equal(applyError, null))
ok('注册了 3 个接口', () => assert.equal(routes.size, 3))

function fakeRes() {
  const res = {
    code: 0,
    body: '',
    headers: {},
    writeHead(code) {
      this.code = code
    },
    end(body) {
      this.body = body || ''
    },
  }
  return res
}

const run = async (path, method = 'GET', headers = {}, body) => {
  const handler = routes.get(path)
  const res = fakeRes()
  const req = {
    method,
    url: path,
    headers: { host: '127.0.0.1:5099', ...headers },
    async *[Symbol.asyncIterator]() {
      if (body !== undefined) yield Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))
    },
  }
  await handler(req, res)
  let json = null
  try {
    json = JSON.parse(res.body)
  } catch {
    json = null
  }
  return { code: res.code, json }
}

const stateRes = await run('/watchtower/state')
const badJson = await run('/watchtower/config', 'POST', {}, '{这不是JSON')
const getConfig = await run('/watchtower/config', 'GET')
const unknownAction = await run('/watchtower/action', 'POST', {}, { type: 'nope' })
const evilHost = await run('/watchtower/state', 'GET', { host: 'evil.example.com' })

ok('GET /state 200 且带 targets', () => {
  assert.equal(stateRes.code, 200)
  assert.ok(Array.isArray(stateRes.json.targets))
  assert.ok(stateRes.json.targets.length >= 1)
})
ok('每个目标都带 status 和一句话说明', () => {
  const t = stateRes.json.targets[0]
  assert.ok(t.status && typeof t.status.note === 'string')
  assert.ok(typeof t.describe === 'string' && t.describe.length > 0)
})
ok('GET /config → 405', () => assert.equal(getConfig.code, 405))
ok('非法 JSON → 400', () => assert.equal(badJson.code, 400))
ok('未知动作 → 400', () => assert.equal(unknownAction.code, 400))
ok('外部 Host → 403', () => assert.equal(evilHost.code, 403))

const added = await run('/watchtower/config', 'POST', {}, {
  target: {
    id: 'wechat-test',
    name: '微信',
    check: { kind: 'process', image: 'WeChat.exe' },
    start: { kind: 'spawn', exe: '' },
    autoStart: false,
  },
})
ok('能加一个新目标', () => {
  assert.equal(added.code, 200)
  assert.ok(added.json.targets.some((t) => t.id === 'wechat-test'))
})

const edited = await run('/watchtower/config', 'POST', {}, {
  target: { id: 'wechat-test', name: '微信改过', autoStart: true, check: { kind: 'process', image: 'WeChat.exe' } },
})
ok('能改已有目标', () => {
  const t = edited.json.targets.find((x) => x.id === 'wechat-test')
  assert.equal(t.name, '微信改过')
  assert.equal(t.autoStart, true)
})

const removed = await run('/watchtower/config', 'POST', {}, { removeTargetId: 'wechat-test' })
ok('能删目标', () => {
  assert.ok(!removed.json.targets.some((t) => t.id === 'wechat-test'))
})

const startUnknown = await run('/watchtower/action', 'POST', {}, { type: 'start', targetId: '不存在的' })
ok('拉一个不存在的目标 → 400', () => assert.equal(startUnknown.code, 400))

console.log('\n通过 ' + passed + ' 项')
try {
  rmSync(sandbox, { recursive: true, force: true })
} catch {}
