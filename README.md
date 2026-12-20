# dsh-watchtower-cj（守护塔）

把原来散在桌面 bat / PowerShell / Windows 计划任务里的三件事，收进一个 DSH 插件：

| 能力 | 以前靠什么 | 现在 |
| --- | --- | --- |
| 自动备份 | `DshVaultBackup`、`DshMindGraph\Daily/Weekly` 等计划任务 | 插件内的定时器，到点调 `maintenance.py` |
| 守护目标自愈 | `SnowLuma Watchdog` 任务 + `qq-health.ps1` | 插件每 2 分钟体检，目标没了就按它自己的方式拉起来 |
| 开关 / 状态面板 | `DS后台总开关.bat`、`系统控制面板.bat` | 设置 → 守护塔 |

## 它做什么

**体检（默认每 120 秒）**

按「守护目标」列表逐个探活。每个目标自己说自己怎么算活着：

| 探活方式 | 判断依据 | 适合谁 |
| --- | --- | --- |
| `port` | TCP 连得上 | SnowLuma（5099）、NapCat（3000）、任何本地服务 |
| `process` | 进程名在 `tasklist` 里 | QQ.exe、WeChat.exe |
| `cmdline` | 命令行里含关键字（可再加脚本名） | node 起的服务，避免把自己算进去 |
| `http` | GET 回来 2xx/3xx | 有健康检查接口的桥 |
| `command` | 跑一条 PowerShell，退出码 0 | 什么都能查 |

另外还会看一眼「桥接」：DS 端口（默认 8643）上有几条已建立连接，说明协议端有没有真的连上。

**自愈**

- 目标没了 → 按它自己的停止方式先停干净，再按启动方式拉起；每个目标独立冷却（默认 600 秒）
- 启动方式两种：`spawn`（可执行文件 + 参数 + 工作目录）、`shell`（一条 PowerShell 命令）
- 默认两个目标：SnowLuma（端口 5099，掉了用 node 拉起）、QQ（只看不拉，拉起来要弹登录框）

**备份**

- 每天 `dailyAt`（默认 04:00）跑 `maintenance.py daily`，跑完再跑一次 `maintenance.py backup` 生成 `mind_graph-日期.json` 快照（`daily` 本身只做巡检/镜像/冷热分区，不写快照）
- 每周 `weeklyDow/weeklyAt`（默认周日 04:30）跑 `maintenance.py weekly`
- 面板可以随时点「立即备份」；跑过就记时间，不会重复跑
- 不想要快照就把 `backup.snapshot` 设成 `false`（面板接口 `snapshotEnabled:false`）

## 为什么改成「目标列表」

老版本写死了 SnowLuma 端口 + QQ 进程两件事。可每个人让 DS 说话的路子不一样：

- 有人 SnowLuma 挂 NapCat
- 有人直接跑 NapCat
- 有人走微信 PC 客户端
- 有人自己写了个 HTTP 桥

写死两个名字，换条路就完全不管用了。现在加一个目标不用改代码，面板里选个预设、填上路径就行。

**升级兼容**：老配置里的 `guard.snowluma` / `guard.qq` 会自动翻译成两个目标，原来填的端口、路径、开关都保留。

## 面板

设置 → 守护塔：

- **守护目标**：每个目标一张卡，看状态、改「参与体检 / 掉了自动拉起」、探一次、拉起、重启、编辑、删除
- **加目标**：下拉选预设（SnowLuma / QQ / 微信 / NapCat / 任意 HTTP / 任意命令 / 空白），加进来再改
- **编辑表单**：名字、探活方式+参数、拉起方式+参数、停止方式+参数、冷却秒、备注
- **体检与桥接**：总开关、间隔、桥接端口、立即体检
- **备份与节奏**：开关、每日/每周时间、立即备份
- **日志**：最近 60 条

## 它做不到什么（必须知道）

1. **DS 挂了它也就停了。** 插件活在 DS 进程里，这是它相对计划任务唯一的真实劣势。
2. 备份脚本 `maintenance.py` 本身不在插件里，插件只是按时去调用它；那个文件被删了，备份照样失败。
3. 它不会替你登录 QQ / 微信，也不会绕开平台风控。微信没有官方机器人接口，这里只能保证客户端进程活着。
4. **语音自动发送没有搬进来。** 现在发语音走 `dsh-dfy-voice` 插件的 `dfy_voice_send_qq` 工具（按需调用），不是常驻自动队列。
5. 原 `qq-watcher.ps1` 里没有消息转发/桥接逻辑（从回收站读出来核对过）：它只做 DSH 运行时守护 QQ、SnowLuma、语音进程三件事。

## 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/watchtower/state` | 状态 + 目标 + 预设 + 日志 |
| POST | `/watchtower/config` | `{target}` 增改单个、`{targets}` 整表替换、`{removeTargetId}` 删除，以及开关/时间/间隔 |
| POST | `/watchtower/action` | `{type:'check'|'backup'}` 或 `{type:'start'|'restart'|'stop'|'test', targetId}` |

前缀是 `/watchtower/*` 不是 `/api/*`：`/api` 是 DS Connection 的 RPC 地盘，裸路由塞进去会被 shared handler 抢走变 404。

所有接口先过信任栅栏（`lib/trust-fence.js`）：非回环 Host、未登录一律拒绝，`connection` 服务缺失时 fail-closed。

## 安装

1. 源码放在任意目录，例如 `<插件目录>\dsh-watchtower-cj`
2. profile `package.json`：`dependencies` 加 `"dsh-watchtower-cj": "file:<插件目录>/dsh-watchtower-cj"`，`dsh.profile.bundles` 加 `"dsh-watchtower-cj"`
3. `node_modules/dsh-watchtower-cj` 建目录联接（`mklink /J`）
4. `cordis.patch.yml` 追加 `- id: watchtower` 条目；按需填 `backup.maintenance`（备份脚本）
5. 重启 DS

## 自测

```powershell
& "<你的 node.exe>" <插件目录>\dsh-watchtower-cj\tests\smoke.mjs
```

覆盖 32 项：时间计算、目标归一化（非法 kind 退回安全值、冷却与端口夹紧、自动生成 id）、老配置迁移、配置优先级、一句话摘要、假宿主下的 3 个接口（200 / 405 / 400 / 403）、增删改目标、拉不存在的目标报 400。
