/**
 * 守护目标：谁该活着、怎么判断、掉了怎么拉起来。
 *
 * 这一层只放纯数据逻辑（默认值、预设、归一化、旧配置迁移、给人看的一句话摘要），
 * 不碰进程也不碰网络，方便单测。
 *
 * 为什么要做成「目标列表」而不是写死 SnowLuma + QQ：
 *   每个人让 DS 说话的路子不一样 —— 有人用 SnowLuma 连 NapCat，有人直接 NapCat，
 *   有人走微信，有人自己写了个 HTTP 桥。写死两个名字，换条路就完全不管用了。
 */

/** 探活方式 */
export const CHECK_KINDS = ['port', 'process', 'cmdline', 'http', 'command']
/** 拉起方式 */
export const START_KINDS = ['spawn', 'shell', 'none']
/** 停掉方式（重启前用） */
export const STOP_KINDS = ['cmdline', 'process', 'none']

let seq = 0
export function newId(prefix = 't') {
  seq += 1
  return `${prefix}${Date.now().toString(36)}${seq.toString(36)}`
}

/** 归一化单个目标：字段缺失填默认、kind 不认识退回安全值 */
export function normalizeTarget(raw = {}, home = '') {
  const t = raw && typeof raw === 'object' ? raw : {}
  const check = t.check && typeof t.check === 'object' ? t.check : {}
  const start = t.start && typeof t.start === 'object' ? t.start : {}
  const stop = t.stop && typeof t.stop === 'object' ? t.stop : {}

  const checkKind = CHECK_KINDS.includes(check.kind) ? check.kind : 'port'
  const startKind = START_KINDS.includes(start.kind) ? start.kind : 'none'
  const stopKind = STOP_KINDS.includes(stop.kind) ? stop.kind : 'none'

  return {
    id: String(t.id || newId()),
    name: String(t.name || '未命名目标').slice(0, 40),
    enabled: t.enabled !== false,
    autoStart: t.autoStart === true,
    cooldownSec: Math.max(30, Math.min(24 * 3600, Number(t.cooldownSec) || 600)),
    note: String(t.note || '').slice(0, 200),
    check: {
      kind: checkKind,
      host: String(check.host || '127.0.0.1'),
      port: Math.max(0, Math.min(65535, Number(check.port) || 0)),
      image: String(check.image || ''),
      marker: String(check.marker || ''),
      script: String(check.script || ''),
      url: String(check.url || ''),
      cmd: String(check.cmd || ''),
      timeoutMs: Math.max(500, Math.min(60000, Number(check.timeoutMs) || 8000)),
    },
    start: {
      kind: startKind,
      exe: String(start.exe || ''),
      args: Array.isArray(start.args) ? start.args.map((a) => String(a)) : [],
      cwd: String(start.cwd || ''),
      cmd: String(start.cmd || ''),
    },
    stop: {
      kind: stopKind,
      image: String(stop.image || ''),
      marker: String(stop.marker || ''),
      script: String(stop.script || ''),
    },
  }
}

/** 默认目标：按当前用户主目录推导，不写死别人的绝对路径 */
export function defaultTargets(home) {
  return [
    normalizeTarget({
      id: 'snowluma',
      name: 'SnowLuma',
      enabled: true,
      autoStart: true,
      cooldownSec: 600,
      note: 'QQ 协议端，WebUI 端口在监听就算活着',
      check: { kind: 'port', host: '127.0.0.1', port: 5099 },
      start: {
        kind: 'spawn',
        exe: `${home}/SnowLuma/app/node.exe`,
        args: ['index.mjs'],
        cwd: `${home}/SnowLuma/app`,
      },
      stop: { kind: 'cmdline', marker: 'SnowLuma', script: 'index.mjs' },
    }),
    normalizeTarget({
      id: 'qq',
      name: 'QQ',
      enabled: true,
      autoStart: false,
      cooldownSec: 600,
      note: '默认只看着，不自动弹登录框',
      check: { kind: 'process', image: 'QQ.exe' },
      start: { kind: 'spawn', exe: '', args: [] },
      stop: { kind: 'none' },
    }),
  ]
}

/**
 * 面板里「添加目标」用的预设。只是模板，加进去之后用户随便改。
 * 空路径/空地址的地方需要用户自己填，不会拿假数据去跑。
 */
export function presets(home) {
  return [
    {
      key: 'snowluma',
      label: 'SnowLuma（QQ 协议端）',
      hint: '端口 5099 探活，掉了用 node 重新拉起',
      target: {
        name: 'SnowLuma',
        check: { kind: 'port', port: 5099 },
        start: { kind: 'spawn', exe: `${home}/SnowLuma/app/node.exe`, args: ['index.mjs'], cwd: `${home}/SnowLuma/app` },
        stop: { kind: 'cmdline', marker: 'SnowLuma', script: 'index.mjs' },
        autoStart: true,
      },
    },
    {
      key: 'qq',
      label: 'QQ 客户端',
      hint: '按进程名看，路径要自己填',
      target: {
        name: 'QQ',
        check: { kind: 'process', image: 'QQ.exe' },
        start: { kind: 'spawn', exe: '' },
        autoStart: false,
      },
    },
    {
      key: 'wechat',
      label: '微信（PC 客户端）',
      hint: '按进程名 WeChat.exe 看；要自动拉起就填微信安装路径',
      target: {
        name: '微信',
        check: { kind: 'process', image: 'WeChat.exe' },
        start: { kind: 'spawn', exe: '' },
        note: '微信没有官方机器人接口，这里只保证客户端活着；收发消息要靠按键自动化或第三方桥',
        autoStart: false,
      },
    },
    {
      key: 'napcat',
      label: 'NapCat（QQ 协议端）',
      hint: '端口探活 + 命令行启动，端口按你实际配置改',
      target: {
        name: 'NapCat',
        check: { kind: 'port', port: 3000 },
        start: { kind: 'shell', cmd: '' },
        stop: { kind: 'cmdline', marker: 'NapCat' },
        autoStart: false,
      },
    },
    {
      key: 'http',
      label: '任意本地 HTTP 服务',
      hint: 'GET 一个地址，返回 2xx/3xx 就算活着',
      target: {
        name: 'HTTP 服务',
        check: { kind: 'http', url: 'http://127.0.0.1:8080/health' },
        start: { kind: 'shell', cmd: '' },
        autoStart: false,
      },
    },
    {
      key: 'command',
      label: '任意命令探活',
      hint: '跑一条命令，退出码 0 就算活着',
      target: {
        name: '自定义探针',
        check: { kind: 'command', cmd: '' },
        start: { kind: 'shell', cmd: '' },
        autoStart: false,
      },
    },
    {
      key: 'blank',
      label: '空白目标（自己填）',
      hint: '什么都不预设',
      target: { name: '新目标', check: { kind: 'port', port: 0 }, start: { kind: 'none' } },
    },
  ]
}

/**
 * 旧配置迁移：老版本只有 guard.snowluma / guard.qq 两个写死的开关。
 * 第一次升级时把它们翻译成 targets，之后就以 targets 为准。
 */
export function migrateLegacy(legacy, home) {
  const out = defaultTargets(home)
  const g = legacy && typeof legacy === 'object' ? legacy : {}
  const sl = g.snowluma && typeof g.snowluma === 'object' ? g.snowluma : null
  const qq = g.qq && typeof g.qq === 'object' ? g.qq : null

  return out.map((t) => {
    if (t.id === 'snowluma' && sl) {
      return normalizeTarget({
        ...t,
        enabled: sl.enabled !== false,
        autoStart: sl.enabled !== false,
        check: { ...t.check, port: Number(sl.port) || 5099 },
        start: {
          kind: 'spawn',
          exe: sl.nodeExe || t.start.exe,
          args: ['index.mjs'],
          cwd: sl.dir || t.start.cwd,
        },
      })
    }
    if (t.id === 'qq' && qq) {
      return normalizeTarget({
        ...t,
        enabled: true,
        autoStart: qq.enabled === true,
        start: { kind: 'spawn', exe: qq.exe || '', args: [] },
      })
    }
    return t
  })
}

/** 一句话说清这个目标在查什么、掉了会怎么办 */
export function describeTarget(t) {
  const c = t.check || {}
  const s = t.start || {}
  let watch = ''
  if (c.kind === 'port') watch = `看端口 ${c.port || '?'}`
  else if (c.kind === 'process') watch = `看进程 ${c.image || '?'}`
  else if (c.kind === 'cmdline') watch = `看命令行含「${c.marker || '?'}${c.script ? ' + ' + c.script : ''}」`
  else if (c.kind === 'http') watch = `GET ${c.url || '?'}`
  else if (c.kind === 'command') watch = `跑命令：${c.cmd ? c.cmd.slice(0, 40) : '未填'}`

  let act = ''
  if (!t.autoStart) act = '掉了只报不拉'
  else if (s.kind === 'spawn') act = s.exe ? `掉了拉起 ${s.exe.split(/[\\/]/).pop()}` : '掉了想拉但没填路径'
  else if (s.kind === 'shell') act = s.cmd ? '掉了跑自定义命令' : '掉了想拉但没填命令'
  else act = '只监控'

  return `${watch}；${act}`
}
