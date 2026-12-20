/**
 * dsh-watchtower-cj 浏览器半（零构建的 __ModuleLoader__ bundle）
 * 在「设置 → 守护塔」注册一个面板：目标增删改、状态、手动动作、备份、日志。
 *
 * 接口前缀是 /watchtower/*，不是 /api/*：
 *   /api 是 DS Connection 的 RPC 地盘，裸路由塞进去会被 shared handler 抢走变 404。
 * 地址用 document.baseURI 解析 —— 桌面版页面是 dsh-app://app/，壳子会把同源路径转发给 Host。
 */
window.__ModuleLoader__.load({
  id: 'dsh-watchtower-cj',
  factory: function (require) {
    var module = { exports: {} }
    var exports = module.exports

    var React = require('react')
    var h = React.createElement
    var Component = React.Component
    var useEffect = React.useEffect
    var useState = React.useState
    var useCallback = React.useCallback

    function routeUrl(path) {
      var base =
        typeof document !== 'undefined' && typeof document.baseURI === 'string'
          ? document.baseURI
          : 'http://dsh.internal/'
      return new URL(String(path).replace(/^\/+/, ''), base).href
    }

    function readJson(res) {
      return res.text().then(function (text) {
        var data = null
        try {
          data = text === '' ? null : JSON.parse(text)
        } catch (e) {
          data = null
        }
        if (!res.ok) throw new Error((data && data.error) || 'HTTP ' + res.status)
        return data
      })
    }
    function apiGet(path) {
      return fetch(routeUrl('watchtower/' + path), { cache: 'no-store', credentials: 'same-origin' }).then(readJson)
    }
    function apiPost(path, body) {
      return fetch(routeUrl('watchtower/' + path), {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body || {}),
      }).then(readJson)
    }

    var CSS = [
      '.wt-root{display:flex;flex-direction:column;gap:12px;padding:4px 2px 26px;font-size:13px;min-width:0;max-width:860px}',
      '.wt-card{border:1px solid rgba(127,127,127,.22);border-radius:10px;padding:12px;display:flex;flex-direction:column;gap:10px}',
      '.wt-title{font-weight:600;font-size:13px}',
      '.wt-hint{opacity:.62;font-size:12px;line-height:1.65;white-space:pre-wrap}',
      '.wt-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}',
      '.wt-item{border:1px solid rgba(127,127,127,.2);border-radius:9px;padding:10px 12px;display:flex;flex-direction:column;gap:7px}',
      '.wt-item-hd{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
      '.wt-name{font-weight:600;font-size:13px}',
      '.wt-dot{display:inline-block;width:8px;height:8px;border-radius:50%;flex:none}',
      '.wt-on{background:#37c26a}',
      '.wt-off{background:#e05555}',
      '.wt-unknown{background:#8a8a8a}',
      '.wt-btn{padding:5px 11px;border-radius:8px;border:1px solid rgba(127,127,127,.34);background:transparent;color:inherit;font:inherit;font-size:12px;cursor:pointer}',
      '.wt-btn:hover{background:rgba(127,127,127,.12)}',
      '.wt-btn.primary{border-color:rgba(120,170,255,.75);background:rgba(120,170,255,.16)}',
      '.wt-btn.danger{border-color:rgba(224,85,85,.6);color:rgba(255,150,150,.95)}',
      '.wt-btn:disabled{opacity:.5;cursor:default}',
      '.wt-form{display:flex;flex-direction:column;gap:9px;border-top:1px dashed rgba(127,127,127,.28);padding-top:10px;margin-top:2px}',
      '.wt-field{display:flex;flex-direction:column;gap:4px}',
      '.wt-field label{font-size:12px;opacity:.75}',
      '.wt-in{width:100%;box-sizing:border-box;padding:6px 9px;border-radius:7px;border:1px solid rgba(127,127,127,.34);background:transparent;color:inherit;font:inherit;font-size:12px}',
      '.wt-in.short{width:96px}',
      '.wt-two{display:flex;gap:10px;flex-wrap:wrap}',
      '.wt-two > .wt-field{flex:1 1 220px;min-width:0}',
      '.wt-label{display:flex;align-items:center;gap:6px;font-size:12px;opacity:.9}',
      '.wt-list{display:flex;flex-direction:column;border:1px solid rgba(127,127,127,.22);border-radius:9px;max-height:32vh;overflow-y:auto;font-size:12px}',
      '.wt-line{padding:6px 10px;border-bottom:1px solid rgba(127,127,127,.12);white-space:pre-wrap;word-break:break-all}',
      '.wt-line:last-child{border-bottom:none}',
      '.wt-err{color:rgba(255,120,120,.95);white-space:pre-wrap}',
      '.wt-state{font-size:12px;opacity:.72}',
    ].join('\n')

    function fmt(ts) {
      if (!ts) return '—'
      var d = new Date(ts)
      var p = function (n) {
        return String(n).padStart(2, '0')
      }
      return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
    }

    function dotClass(alive) {
      if (alive === true) return 'wt-on'
      if (alive === false) return 'wt-off'
      return 'wt-unknown'
    }

    var CHECK_LABEL = {
      port: '端口在监听',
      process: '进程在跑',
      cmdline: '命令行匹配到进程',
      http: 'HTTP 返回 2xx/3xx',
      command: '命令退出码 0',
    }
    var START_LABEL = { spawn: '启动可执行文件', shell: '跑一条命令', none: '只监控，不拉' }
    var STOP_LABEL = { cmdline: '按命令行杀进程', process: '按进程名杀', none: '重启前不停' }
    var KIND_TIP = {
      port: '填端口号，连得上就算活着',
      process: '填进程名，例如 QQ.exe / WeChat.exe',
      cmdline: '填命令行里的关键字，node 起的服务靠这个',
      http: '填一个地址，GET 回来 2xx/3xx 算活着',
      command: '填一条 PowerShell 命令，退出码 0 算活着',
    }

    function blankDraft(preset) {
      var t = (preset && preset.target) || {}
      return {
        id: '',
        name: t.name || '新目标',
        enabled: true,
        autoStart: t.autoStart === true,
        cooldownSec: t.cooldownSec || 600,
        note: t.note || '',
        check: Object.assign({ kind: 'port', host: '127.0.0.1', port: 0, image: '', marker: '', script: '', url: '', cmd: '', timeoutMs: 8000 }, t.check || {}),
        start: Object.assign({ kind: 'none', exe: '', argsText: '', cwd: '', cmd: '' }, t.start || {}),
        stop: Object.assign({ kind: 'none', image: '', marker: '', script: '' }, t.stop || {}),
      }
    }

    function toDraft(t) {
      return {
        id: t.id,
        name: t.name,
        enabled: t.enabled !== false,
        autoStart: !!t.autoStart,
        cooldownSec: t.cooldownSec || 600,
        note: t.note || '',
        check: Object.assign({ host: '127.0.0.1', port: 0, image: '', marker: '', script: '', url: '', cmd: '', timeoutMs: 8000 }, t.check || {}),
        start: Object.assign({ exe: '', cwd: '', cmd: '' }, t.start || {}, {
          argsText: Array.isArray(t.start && t.start.args) ? t.start.args.join(' ') : '',
        }),
        stop: Object.assign({ image: '', marker: '', script: '' }, t.stop || {}),
      }
    }

    function fromDraft(d) {
      return {
        id: d.id || undefined,
        name: d.name,
        enabled: d.enabled,
        autoStart: d.autoStart,
        cooldownSec: d.cooldownSec,
        note: d.note,
        check: {
          kind: d.check.kind,
          host: d.check.host,
          port: Number(d.check.port) || 0,
          image: d.check.image,
          marker: d.check.marker,
          script: d.check.script,
          url: d.check.url,
          cmd: d.check.cmd,
          timeoutMs: Number(d.check.timeoutMs) || 8000,
        },
        start: {
          kind: d.start.kind,
          exe: d.start.exe,
          args: String(d.start.argsText || '')
            .split(/\s+/)
            .map(function (s) {
              return s.trim()
            })
            .filter(Boolean),
          cwd: d.start.cwd,
          cmd: d.start.cmd,
        },
        stop: { kind: d.stop.kind, image: d.stop.image, marker: d.stop.marker, script: d.stop.script },
      }
    }

    function Panel() {
      var s0 = useState({
        data: null,
        error: '',
        msg: '',
        busy: '',
        editing: '',
        draft: null,
      })
      var st = s0[0]
      var set = s0[1]

      var patch = function (p) {
        set(function (prev) {
          return Object.assign({}, prev, p)
        })
      }

      var load = useCallback(function () {
        apiGet('state')
          .then(function (d) {
            patch({ data: d, error: '' })
          })
          .catch(function (e) {
            patch({ data: null, error: String(e.message || e) })
          })
      }, [])

      useEffect(function () {
        load()
      }, [load])

      var post = function (path, body, label, keep) {
        patch({ busy: label, msg: '' })
        return apiPost(path, body)
          .then(function (d) {
            // config 直接回 viewOf()，action 回 { ok, result, state }，两种都要认
            var fresh = d && d.state ? d.state : d && Array.isArray(d.targets) ? d : null
            var next = { data: fresh || st.data, error: '', busy: '', msg: label + '：完成' }
            if (d && d.ok === false) next.msg = label + '：没成功' + (d.error || (d.result && d.result.error) ? '（' + (d.error || d.result.error) + '）' : '')
            if (!keep) {
              next.editing = ''
              next.draft = null
            }
            set(function (prev) {
              return Object.assign({}, prev, next)
            })
          })
          .catch(function (e) {
            patch({ busy: '', msg: label + '失败：' + String(e.message || e) })
          })
      }

      var act = function (type, targetId, label) {
        return post('action', { type: type, targetId: targetId }, label)
      }

      if (st.error) {
        return h(
          'div',
          { className: 'wt-root' },
          h('div', { className: 'wt-err' }, '读不到守护塔状态：' + st.error),
          h(
            'div',
            { className: 'wt-row' },
            h('button', { className: 'wt-btn', onClick: load }, '重试'),
          ),
        )
      }

      if (!st.data) return h('div', { className: 'wt-root' }, h('div', { className: 'wt-hint' }, '加载中…'))

      var d = st.data
      var targets = d.targets || []
      var g = d.guard || {}
      var b = d.backup || {}
      var last = b.last || {}
      var presets = d.presets || []

      var startEdit = function (t) {
        patch({ editing: t.id, draft: toDraft(t), msg: '' })
      }
      var startAdd = function (key) {
        var p = null
        for (var i = 0; i < presets.length; i++) if (presets[i].key === key) p = presets[i]
        patch({ editing: '__new__', draft: blankDraft(p), msg: '' })
      }
      var cancelEdit = function () {
        patch({ editing: '', draft: null })
      }
      var saveDraft = function () {
        var body = fromDraft(st.draft)
        if (!body.name || !body.name.trim()) {
          patch({ msg: '名字不能空着' })
          return
        }
        post('config', { target: body }, '保存目标', false)
      }
      var setDraft = function (p) {
        set(function (prev) {
          return Object.assign({}, prev, { draft: Object.assign({}, prev.draft, p) })
        })
      }
      var setCheck = function (p) {
        set(function (prev) {
          return Object.assign({}, prev, { draft: Object.assign({}, prev.draft, { check: Object.assign({}, prev.draft.check, p) }) })
        })
      }
      var setStart = function (p) {
        set(function (prev) {
          return Object.assign({}, prev, { draft: Object.assign({}, prev.draft, { start: Object.assign({}, prev.draft.start, p) }) })
        })
      }
      var setStop = function (p) {
        set(function (prev) {
          return Object.assign({}, prev, { draft: Object.assign({}, prev.draft, { stop: Object.assign({}, prev.draft.stop, p) }) })
        })
      }

      var renderForm = function () {
        var dd = st.draft
        if (!dd) return null
        var ck = dd.check
        var sp = dd.start
        var sp2 = dd.stop

        var checkFields = []
        if (ck.kind === 'port') {
          checkFields.push(
            h('div', { className: 'wt-two', key: 'p' },
              h('div', { className: 'wt-field' }, h('label', null, '主机'),
                h('input', { className: 'wt-in', value: ck.host, onChange: function (e) { setCheck({ host: e.target.value }) } })),
              h('div', { className: 'wt-field' }, h('label', null, '端口'),
                h('input', { className: 'wt-in', value: ck.port, onChange: function (e) { setCheck({ port: e.target.value }) } })),
            ),
          )
        } else if (ck.kind === 'process') {
          checkFields.push(h('div', { className: 'wt-field', key: 'i' }, h('label', null, '进程名（带 .exe）'),
            h('input', { className: 'wt-in', value: ck.image, placeholder: 'WeChat.exe', onChange: function (e) { setCheck({ image: e.target.value }) } })))
        } else if (ck.kind === 'cmdline') {
          checkFields.push(
            h('div', { className: 'wt-two', key: 'm' },
              h('div', { className: 'wt-field' }, h('label', null, '命令行关键字'),
                h('input', { className: 'wt-in', value: ck.marker, placeholder: 'SnowLuma', onChange: function (e) { setCheck({ marker: e.target.value }) } })),
              h('div', { className: 'wt-field' }, h('label', null, '附带脚本名（可空）'),
                h('input', { className: 'wt-in', value: ck.script, placeholder: 'index.mjs', onChange: function (e) { setCheck({ script: e.target.value }) } })),
            ),
          )
        } else if (ck.kind === 'http') {
          checkFields.push(h('div', { className: 'wt-field', key: 'u' }, h('label', null, '要 GET 的地址'),
            h('input', { className: 'wt-in', value: ck.url, placeholder: 'http://127.0.0.1:8080/health', onChange: function (e) { setCheck({ url: e.target.value }) } })))
        } else if (ck.kind === 'command') {
          checkFields.push(h('div', { className: 'wt-field', key: 'c' }, h('label', null, '命令（退出码 0 算活着）'),
            h('input', { className: 'wt-in', value: ck.cmd, placeholder: 'Get-Process WeChat -ErrorAction Stop', onChange: function (e) { setCheck({ cmd: e.target.value }) } })))
        }

        var startFields = []
        if (sp.kind === 'spawn') {
          startFields.push(
            h('div', { className: 'wt-field', key: 'e' }, h('label', null, '可执行文件完整路径'),
              h('input', { className: 'wt-in', value: sp.exe, placeholder: '例如 D:/SnowLuma/app/node.exe', onChange: function (e) { setStart({ exe: e.target.value }) } })),
            h('div', { className: 'wt-two', key: 'ac' },
              h('div', { className: 'wt-field' }, h('label', null, '参数（空格分隔）'),
                h('input', { className: 'wt-in', value: sp.argsText, placeholder: 'index.mjs', onChange: function (e) { setStart({ argsText: e.target.value }) } })),
              h('div', { className: 'wt-field' }, h('label', null, '工作目录（可空）'),
                h('input', { className: 'wt-in', value: sp.cwd, onChange: function (e) { setStart({ cwd: e.target.value }) } })),
            ),
          )
        } else if (sp.kind === 'shell') {
          startFields.push(h('div', { className: 'wt-field', key: 'c' }, h('label', null, '启动命令（PowerShell 执行）'),
            h('input', { className: 'wt-in', value: sp.cmd, placeholder: 'Start-Process C:\\QQ\\QQ.exe', onChange: function (e) { setStart({ cmd: e.target.value }) } })))
        }

        var stopFields = []
        if (sp2.kind === 'cmdline') {
          stopFields.push(
            h('div', { className: 'wt-two', key: 's' },
              h('div', { className: 'wt-field' }, h('label', null, '命令行关键字'),
                h('input', { className: 'wt-in', value: sp2.marker, onChange: function (e) { setStop({ marker: e.target.value }) } })),
              h('div', { className: 'wt-field' }, h('label', null, '附带脚本名（可空）'),
                h('input', { className: 'wt-in', value: sp2.script, onChange: function (e) { setStop({ script: e.target.value }) } })),
            ),
          )
        } else if (sp2.kind === 'process') {
          stopFields.push(h('div', { className: 'wt-field', key: 'p' }, h('label', null, '进程名'),
            h('input', { className: 'wt-in', value: sp2.image, placeholder: 'WeChat.exe', onChange: function (e) { setStop({ image: e.target.value }) } })))
        }

        return h(
          'div',
          { className: 'wt-form' },
          h('div', { className: 'wt-two' },
            h('div', { className: 'wt-field' }, h('label', null, '名字（面板上显示）'),
              h('input', { className: 'wt-in', value: dd.name, onChange: function (e) { setDraft({ name: e.target.value }) } })),
            h('div', { className: 'wt-field' }, h('label', null, '重启冷却（秒）'),
              h('input', { className: 'wt-in', value: dd.cooldownSec, onChange: function (e) { setDraft({ cooldownSec: e.target.value }) } })),
          ),
          h('div', { className: 'wt-row' },
            h('label', { className: 'wt-label' },
              h('input', { type: 'checkbox', checked: !!dd.enabled, onChange: function (e) { setDraft({ enabled: e.target.checked }) } }),
              '参与体检'),
            h('label', { className: 'wt-label' },
              h('input', { type: 'checkbox', checked: !!dd.autoStart, onChange: function (e) { setDraft({ autoStart: e.target.checked }) } }),
              '掉了自动拉起'),
          ),
          h('div', { className: 'wt-field' },
            h('label', null, '怎么判断它还活着'),
            h('select', { className: 'wt-in', value: dd.check.kind, onChange: function (e) { setCheck({ kind: e.target.value }) } },
              Object.keys(CHECK_LABEL).map(function (k) {
                return h('option', { key: k, value: k }, CHECK_LABEL[k])
              }),
            ),
            h('div', { className: 'wt-hint' }, KIND_TIP[dd.check.kind] || ''),
          ),
          checkFields,
          h('div', { className: 'wt-field' },
            h('label', null, '掉了怎么拉起来'),
            h('select', { className: 'wt-in', value: dd.start.kind, onChange: function (e) { setStart({ kind: e.target.value }) } },
              Object.keys(START_LABEL).map(function (k) {
                return h('option', { key: k, value: k }, START_LABEL[k])
              }),
            ),
          ),
          startFields,
          h('div', { className: 'wt-field' },
            h('label', null, '重启前怎么把它停掉'),
            h('select', { className: 'wt-in', value: dd.stop.kind, onChange: function (e) { setStop({ kind: e.target.value }) } },
              Object.keys(STOP_LABEL).map(function (k) {
                return h('option', { key: k, value: k }, STOP_LABEL[k])
              }),
            ),
          ),
          stopFields,
          h('div', { className: 'wt-field' }, h('label', null, '备注（给自己看）'),
            h('input', { className: 'wt-in', value: dd.note, onChange: function (e) { setDraft({ note: e.target.value }) } })),
          h('div', { className: 'wt-row' },
            h('button', { className: 'wt-btn primary', disabled: !!st.busy, onClick: saveDraft }, '保存'),
            h('button', { className: 'wt-btn', disabled: !!st.busy, onClick: cancelEdit }, '取消'),
          ),
        )
      }

      var targetItems = targets.map(function (t) {
        var alive = t.status ? t.status.alive : null
        var editing = st.editing === t.id
        return h(
          'div',
          { className: 'wt-item', key: t.id },
          h(
            'div',
            { className: 'wt-item-hd' },
            h('span', { className: 'wt-dot ' + dotClass(alive) }),
            h('span', { className: 'wt-name' }, t.name),
            h('span', { className: 'wt-hint' }, t.enabled ? '' : '（已停用）'),
            h('span', { className: 'wt-state', style: { flex: 1 } },
              alive === null ? '没体检过' : (alive ? '正常' : '没活着') + (t.status && t.status.note ? ' · ' + t.status.note : '')),
            t.cooldownLeft > 0 ? h('span', { className: 'wt-hint' }, '冷却 ' + t.cooldownLeft + 's') : null,
          ),
          h('div', { className: 'wt-hint' }, t.describe || ''),
          h(
            'div',
            { className: 'wt-row' },
            h('label', { className: 'wt-label' },
              h('input', {
                type: 'checkbox',
                checked: !!t.enabled,
                disabled: !!st.busy,
                onChange: function (e) { post('config', { target: Object.assign({}, t, { status: undefined, describe: undefined, count: undefined, cooldownLeft: undefined, enabled: e.target.checked }) }, '保存「' + t.name + '」') },
              }),
              '参与体检',
            ),
            h('label', { className: 'wt-label' },
              h('input', {
                type: 'checkbox',
                checked: !!t.autoStart,
                disabled: !!st.busy,
                onChange: function (e) { post('config', { target: Object.assign({}, t, { status: undefined, describe: undefined, count: undefined, cooldownLeft: undefined, autoStart: e.target.checked }) }, '保存「' + t.name + '」') },
              }),
              '掉了自动拉起',
            ),
            h('span', { style: { flex: 1 } }),
            h('button', { className: 'wt-btn', disabled: !!st.busy, onClick: function () { act('test', t.id, '体检「' + t.name + '」') } }, '探一次'),
            h('button', { className: 'wt-btn', disabled: !!st.busy || t.start.kind === 'none', onClick: function () { act('start', t.id, '拉起「' + t.name + '」') } }, '拉起'),
            h('button', { className: 'wt-btn', disabled: !!st.busy || t.start.kind === 'none', onClick: function () { act('restart', t.id, '重启「' + t.name + '」') } }, '重启'),
            h('button', { className: 'wt-btn', disabled: !!st.busy, onClick: function () { editing ? cancelEdit() : startEdit(t) } }, editing ? '收起' : '编辑'),
            h('button', {
              className: 'wt-btn danger',
              disabled: !!st.busy,
              onClick: function () {
                if (typeof window !== 'undefined' && window.confirm && !window.confirm('删掉「' + t.name + '」这个守护目标？（只影响守护，不会动那个程序本身）')) return
                post('config', { removeTargetId: t.id }, '删除「' + t.name + '」')
              },
            }, '删除'),
          ),
          h('div', { className: 'wt-hint' }, '累计自动拉起 ' + (t.count || 0) + ' 次'),
          editing ? renderForm() : null,
        )
      })

      return h(
        'div',
        { className: 'wt-root' },

        h(
          'div',
          { className: 'wt-card' },
          h('div', { className: 'wt-title' }, '守护目标'),
          h('div', { className: 'wt-hint' },
            '每个目标自己说清楚：查什么、掉了怎么拉、要不要拉。换条发消息的路（微信、NapCat、自己的桥）就加一个目标，不用改代码。'),
          targetItems.length ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } }, targetItems) : h('div', { className: 'wt-hint' }, '还没有目标，下面选一个预设加进来。'),
          h(
            'div',
            { className: 'wt-row' },
            h('select', {
              className: 'wt-in',
              style: { width: 'auto', minWidth: '200px' },
              value: st.addKey || '',
              onChange: function (e) { patch({ addKey: e.target.value }) },
            },
              h('option', { value: '' }, '选一个预设…'),
              presets.map(function (p) {
                return h('option', { key: p.key, value: p.key }, p.label)
              }),
            ),
            h('button', {
              className: 'wt-btn primary',
              disabled: !st.addKey || !!st.busy,
              onClick: function () { startAdd(st.addKey); patch({ addKey: '' }) },
            }, '加进来'),
          ),
          st.editing === '__new__' ? renderForm() : null,
          st.msg ? h('div', { className: 'wt-hint' }, st.msg) : null,
        ),

        h(
          'div',
          { className: 'wt-card' },
          h('div', { className: 'wt-title' }, '体检与桥接'),
          h(
            'div',
            { className: 'wt-row' },
            h('label', { className: 'wt-label' },
              h('input', {
                type: 'checkbox', checked: !!g.enabled,
                onChange: function (e) { post('config', { guardEnabled: e.target.checked }, '保存体检开关') },
              }),
              '自动体检并拉起'),
            h('span', { className: 'wt-label' }, '间隔（秒）',
              h('input', { className: 'wt-in short', defaultValue: String(g.intervalSec), onBlur: function (e) { post('config', { intervalSec: e.target.value }, '保存体检间隔') } }),
            ),
            h('span', { className: 'wt-label' }, '桥接端口',
              h('input', { className: 'wt-in short', defaultValue: String(g.bridgePort), onBlur: function (e) { post('config', { bridgePort: e.target.value }, '保存桥接端口') } }),
            ),
          ),
          h('div', { className: 'wt-hint' },
            '桥接：' + (g.bridge || 0) + ' 条已建立连接（这个数说明协议端有没有真的连到 DS）· 上次体检 ' + fmt(g.at)),
          h('div', { className: 'wt-row' },
            h('button', { className: 'wt-btn primary', disabled: st.busy === '立即体检', onClick: function () { post('action', { type: 'check' }, '立即体检') } },
              st.busy === '立即体检' ? '体检中…' : '立即体检'),
          ),
        ),

        h(
          'div',
          { className: 'wt-card' },
          h('div', { className: 'wt-title' }, '备份与节奏'),
          h(
            'div',
            { className: 'wt-row' },
            h('label', { className: 'wt-label' },
              h('input', { type: 'checkbox', checked: !!b.enabled, onChange: function (e) { post('config', { backupEnabled: e.target.checked }, '保存备份开关') } }),
              '自动备份'),
            h('span', { className: 'wt-label' }, '每天',
              h('input', { className: 'wt-in short', defaultValue: b.dailyAt, onBlur: function (e) { post('config', { dailyAt: e.target.value }, '保存日备份时间') } }),
            ),
            h('span', { className: 'wt-label' }, '每周',
              h('select', { className: 'wt-in', style: { width: 'auto' }, value: String(b.weeklyDow), onChange: function (e) { post('config', { weeklyDow: e.target.value }, '保存周备份星期') } },
                ['周日', '周一', '周二', '周三', '周四', '周五', '周六'].map(function (n, i) {
                  return h('option', { key: i, value: String(i) }, n)
                }),
              ),
            ),
            h('span', { className: 'wt-label' }, '时刻',
              h('input', { className: 'wt-in short', defaultValue: b.weeklyAt, onBlur: function (e) { post('config', { weeklyAt: e.target.value }, '保存周备份时间') } }),
            ),
          ),
          h('div', { className: 'wt-hint' },
            '最近一次备份：' + (last.lastArg ? last.lastArg + '（' + fmt(last.lastAt) + '，' + (last.lastOk ? '成功' : '失败') + '）' : '还没跑过') +
            '\n备份调 maintenance.py，产物在 DS 数据目录下的 dsh-data\\backup。'),
          h('div', { className: 'wt-row' },
            h('button', { className: 'wt-btn', disabled: st.busy === '立即备份', onClick: function () { post('action', { type: 'backup', arg: 'daily' }, '立即备份') } },
              st.busy === '立即备份' ? '备份中…' : '立即备份'),
          ),
        ),

        h(
          'div',
          { className: 'wt-card' },
          h('div', { className: 'wt-title' }, '日志'),
          h(
            'div',
            { className: 'wt-list' },
            (d.log || []).slice().reverse().map(function (line, i) {
              return h('div', { key: i, className: 'wt-line' }, line)
            }),
          ),
          h('div', { className: 'wt-row' }, h('button', { className: 'wt-btn', onClick: load }, '刷新')),
        ),
      )
    }

    class ErrorBoundary extends Component {
      constructor(props) {
        super(props)
        this.state = { error: null }
      }
      static getDerivedStateFromError(error) {
        return { error: error }
      }
      render() {
        if (this.state.error) {
          var msg = String((this.state.error && this.state.error.message) || this.state.error)
          return h('div', { className: 'wt-root' }, h('div', { className: 'wt-err' }, '这个面板渲染时出错了：' + msg))
        }
        return this.props.children
      }
    }

    function apply(ctx) {
      ctx.effect(function () {
        var id = 'dsh-watchtower-cj-styles'
        if (document.getElementById(id) === null) {
          var style = document.createElement('style')
          style.id = id
          style.textContent = CSS
          document.head.appendChild(style)
        }
        return function () {
          var el = document.getElementById(id)
          if (el !== null && el.parentNode !== null) el.parentNode.removeChild(el)
        }
      }, 'dsh-watchtower-cj: styles')

      ctx.slots.inject('settings.section', function () {
        return ctx.slots.register(
          {
            name: 'settings.section',
            id: 'watchtower',
            order: 97,
            label: function () { return '守护塔' },
          },
          function (props) {
            return h(ErrorBoundary, null, h(Panel, props || {}))
          },
        )
      })
    }

    module.exports = {
      name: 'watchtower',
      inject: ['slots'],
      apply: apply,
    }
    return module.exports
  },
})
