# dsh-watchtower-cj（守护塔）

把原来散在桌面 bat / PowerShell / Windows 计划任务里的三件事，收进一个 DSH 插件：

| 能力 | 以前靠什么 | 现在 |
| --- | --- | --- |
| 自动备份 | `DshVaultBackup`、`DshMindGraph\Daily/Weekly` 等计划任务 | 插件内的定时器，到点调 `maintenance.py` |
| SnowLuma 掉线自愈 | `SnowLuma Watchdog` 任务 + `qq-health.ps1` | 插件每 2 分钟体检，进程没了就重启（10 分钟内只重启一次） |
| 开关 / 状态面板 | `DS后台总开关.bat`、`系统控制面板.bat` | 设置 → 守护塔 |

## 它做什么

**体检（默认每 120 秒）**

- QQ 进程在不在（`tasklist` 查 `QQ.exe`）
- SnowLuma 活着 = 它的 WebUI 端口 **5099** 在监听（比按进程名判断可靠；按进程名会把自己算进去——插件有可能就跑在 `SnowLuma\app\node.exe` 上）
- 桥接 = DSH 这边 **8643** 上有几条已建立连接（SnowLuma 作为客户端连过来；DS 没开时 0 条是正常的）

**自愈**

- 5099 没监听 → 先按住命令行里带 `SnowLuma` + `index.mjs` 的 node 进程杀掉，再用 `SnowLuma\app\node.exe index.mjs` 拉起来
- 每个目标 10 分钟冷却，避免疯狂重启
- QQ 默认**只报告不拉起**（拉起来要弹登录框，容易吓人）；面板里可以打开

**备份**

- 每天 `dailyAt`（默认 04:00）跑 `maintenance.py daily`，跑完再跑一次 `maintenance.py backup` 生成 `mind_graph-日期.json` 快照（`maintenance.py daily` 本身只做巡检/镜像/冷热分区，不写快照）
- 每周 `weeklyDow/weeklyAt`（默认周日 04:30）跑 `maintenance.py weekly`
- 面板可以随时点「立即备份」；跑过就记时间，不会重复跑
- 不想要快照就把 `backup.snapshot` 设成 `false`（面板接口 `snapshotEnabled:false`）

## 它做不到什么（必须知道）

1. **DS 挂了它也就停了。** 插件活在 DS 进程里，这是它相对计划任务唯一的真实劣势。
2. 备份脚本 `maintenance.py` 本身不在插件里，插件只是按时去调用它；那个文件被删了，备份照样失败。
3. 它不会替你登录 QQ，也不会绕开 SnowLuma 的登录/风控。
4. **语音自动发送没有搬进来。** 旧的 `qq-watcher.ps1` 里有一段「`pythonw` 跑 `dsh-qq-voice.py`，进程没了就拉起来」的看护；`dsh-qq-voice.py` 本身是一个独立的 Python 队列推送脚本，本插件没有复制它的逻辑。现在发语音走 `dsh-dfy-voice` 插件的 `dfy_voice_send_qq` 工具（按需调用），不是常驻自动队列。
5. 原 `qq-watcher.ps1` 里**没有**消息转发/桥接逻辑（我把它从回收站读出来核对过）：它只做 DSH 运行时守护 QQ、SnowLuma、语音进程三件事。所以本插件不欠什么消息链路。

## 面板

设置 → 守护塔：状态、开关、立即体检 / 启动 QQ / 重启 SnowLuma / 立即备份、最近日志。

## 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/watchtower/state` | 状态 + 配置 + 日志 |
| POST | `/api/watchtower/config` | 改开关/时间/间隔，写盘保存 |
| POST | `/api/watchtower/action` | `{type:'check'|'start-qq'|'restart-snowluma'|'backup', arg}` |

所有接口先过信任栅栏（`lib/trust-fence.js`）：非回环 Host、未登录一律拒绝，`connection` 服务缺失时 fail-closed。

## 安装

1. 源码放在任意目录，例如 `<插件目录>\dsh-watchtower-cj`
2. profile `package.json`：`dependencies` 加 `"dsh-watchtower-cj": "file:<插件目录>/dsh-watchtower-cj"`，`dsh.profile.bundles` 加 `"dsh-watchtower-cj"`
3. `node_modules/dsh-watchtower-cj` 建目录联接（`mklink /J`）
4. `cordis.patch.yml` 追加 `- id: watchtower` 条目；按需填 `backup.maintenance`（备份脚本）和 `guard.qq.exe`（要自动拉起 QQ 时）
5. 重启 DS

## 自测

```powershell
& "<你的 node.exe>" <插件目录>\dsh-watchtower-cj\tests\smoke.mjs
```

覆盖：时间计算（到点才跑、跑过不重跑、周任务星期判断）、配置合并、假宿主下的 3 个接口（200 / 405 / 400 / 403）。
