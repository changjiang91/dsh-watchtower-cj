/**
 * 守护塔自测：只测纯逻辑（时间计算）+ 用假宿主跑一遍 apply 和三个接口。
 * 跑法：node tests/smoke.mjs
 */
import assert from 'node:assert/strict'
import { dueDaily, dueWeekly, parseHHMM } from '../lib/schedule.js'
import { apply, __internals } from '../index.js'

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

console.log('配置合并')
ok('嵌套配置补齐默认值', () => {
  const cfg = __internals.mergeConfig({ guard: { intervalSec: 10 }, backup: { dailyAt: '03:00' } }, {})
  assert.equal(cfg.guard.intervalSec, 30) // 下限 30
  assert.equal(cfg.backup.dailyAt, '03:00')
  assert.equal(cfg.guard.snowluma.port, 5099)
  assert.equal(cfg.guard.bridgePort, 8643)
  assert.equal(cfg.backup.timeoutSec, 900)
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
  apply(ctx, { enabled: false })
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
      if (body !== undefined) yield Buffer.from(JSON.stringify(body))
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

const results = []
results.push(['GET /state 200', await run('/api/watchtower/state')])
results.push(['POST /config 400 非法 JSON', await run('/api/watchtower/config', 'POST', {}, undefined)])
results.push(['GET /config → 405', await run('/api/watchtower/config', 'GET')])
results.push(['POST /action 未知动作 → 400', await run('/api/watchtower/action', 'POST', {}, { type: 'nope' })])
results.push(['外部 Host → 403', await run('/api/watchtower/state', 'GET', { host: 'evil.example.com' })])

ok('GET /state 返回 200 且带结构', () => {
  const r = results[0][1]
  assert.equal(r.code, 200)
  assert.ok(r.json && r.json.guard && r.json.backup)
})
ok('GET /config → 405', () => {
  assert.equal(results[2][1].code, 405)
})
ok('未知动作 → 400', () => assert.equal(results[3][1].code, 400))
ok('外部 Host → 403', () => assert.equal(results[4][1].code, 403))

console.log('\n通过 ' + passed + ' 项')
