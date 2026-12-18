/**
 * dsh-watchtower-cj 浏览器半（零构建的 __ModuleLoader__ bundle）
 * 在「设置 → 守护塔」注册一个面板：状态、开关、手动触发、日志。
 * 数据全走同源 HTTP /api/watchtower/*，宿主挂了只显示红字，不会带崩设置页。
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

    var API = '/api/watchtower'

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
      return fetch(API + path, { cache: 'no-store' }).then(readJson)
    }
    function apiPost(path, body) {
      return fetch(API + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body || {}),
      }).then(readJson)
    }

    var CSS = [
      '.wt-root{display:flex;flex-direction:column;gap:12px;padding:4px 2px 24px;font-size:13px;min-width:0}',
      '.wt-card{border:1px solid rgba(127,127,127,.22);border-radius:10px;padding:12px;display:flex;flex-direction:column;gap:10px}',
      '.wt-title{font-weight:600;font-size:13px}',
      '.wt-hint{opacity:.62;font-size:12px;line-height:1.65;white-space:pre-wrap}',
      '.wt-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}',
      '.wt-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px}',
      '.wt-item{border:1px solid rgba(127,127,127,.18);border-radius:9px;padding:9px 11px;display:flex;flex-direction:column;gap:3px}',
      '.wt-item b{font-size:15px}',
      '.wt-dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px;vertical-align:1px}',
      '.wt-on{background:#37c26a}',
      '.wt-off{background:#e05555}',
      '.wt-warn{background:#e0a545}',
      '.wt-btn{padding:6px 12px;border-radius:8px;border:1px solid rgba(127,127,127,.34);background:transparent;color:inherit;font:inherit;cursor:pointer}',
      '.wt-btn:hover{background:rgba(127,127,127,.12)}',
      '.wt-btn.primary{border-color:rgba(120,170,255,.75);background:rgba(120,170,255,.16)}',
      '.wt-btn:disabled{opacity:.5;cursor:default}',
      '.wt-in{width:88px;box-sizing:border-box;padding:5px 8px;border-radius:7px;border:1px solid rgba(127,127,127,.34);background:transparent;color:inherit;font:inherit}',
      '.wt-label{display:flex;align-items:center;gap:6px;font-size:12px;opacity:.9}',
      '.wt-list{display:flex;flex-direction:column;border:1px solid rgba(127,127,127,.22);border-radius:9px;max-height:34vh;overflow-y:auto;font-size:12px}',
      '.wt-line{padding:6px 10px;border-bottom:1px solid rgba(127,127,127,.12);white-space:pre-wrap;word-break:break-all}',
      '.wt-line:last-child{border-bottom:none}',
      '.wt-err{color:rgba(255,120,120,.95);white-space:pre-wrap}',
    ].join('\n')

    function Dot(props) {
      return h('span', { className: 'wt-dot ' + (props.on ? 'wt-on' : 'wt-off') })
    }

    function Item(props) {
      return h(
        'div',
        { className: 'wt-item' },
        h('div', { className: 'wt-hint' }, props.label),
        h('b', null, h(Dot, { on: !!props.on }), props.text),
      )
    }

    function fmt(ts) {
      if (!ts) return '—'
      var d = new Date(ts)
      var p = function (n) {
        return String(n).padStart(2, '0')
      }
      return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
    }

    function Panel() {
      var s = useState({ data: null, error: '', msg: '', busy: '' })
      var st = s[0]
      var set = s[1]

      var load = useCallback(function () {
        apiGet('/state')
          .then(function (d) {
            set({ data: d, error: '', msg: '', busy: '' })
          })
          .catch(function (e) {
            set({ data: null, error: String(e.message || e), msg: '', busy: '' })
          })
      }, [])

      useEffect(function () {
        load()
      }, [load])

      var post = function (path, body, label) {
        set(Object.assign({}, st, { busy: label, msg: '' }))
        apiPost(path, body)
          .then(function (d) {
            set({ data: d.state || st.data, error: '', msg: label + '：完成', busy: '' })
          })
          .catch(function (e) {
            set(Object.assign({}, st, { busy: '', msg: label + '失败：' + String(e.message || e) }))
          })
      }

      if (st.error) return h('div', { className: 'wt-root' }, h('div', { className: 'wt-err' }, '读不到守护塔状态：' + st.error))

      if (!st.data) return h('div', { className: 'wt-root' }, h('div', { className: 'wt-hint' }, '加载中…'))

      var d = st.data
      var g = d.guard || {}
      var gs = g.status || {}
      var b = d.backup || {}
      var last = b.last || {}

      var toggle = function (key, value) {
        var body = {}
        body[key] = value
        post('/config', body, '保存设置')
      }

      return h(
        'div',
        { className: 'wt-root' },

        h(
          'div',
          { className: 'wt-card' },
          h('div', { className: 'wt-title' }, '现在的状态'),
          h(
            'div',
            { className: 'wt-grid' },
            h(Item, { label: 'QQ 进程', on: gs.qq, text: gs.qq ? '在跑' : '没在跑' }),
            h(Item, { label: 'SnowLuma 端口 ' + (g.snowlumaPort || 5099), on: gs.snowluma, text: gs.snowluma ? '在监听' : '没监听' }),
            h(Item, { label: '桥接 ' + (g.bridgePort || 8643) + ' 连接', on: (gs.bridge || 0) > 0, text: (gs.bridge || 0) + ' 条' }),
            h(Item, { label: '上次体检', on: !!gs.at, text: fmt(gs.at) }),
          ),
          h(
            'div',
            { className: 'wt-hint' },
            '最近一次备份：' +
              (last.lastArg ? last.lastArg + '（' + fmt(last.lastAt) + '，' + (last.lastOk ? '成功' : '失败') + '）' : '还没跑过') +
              '\n自动重启次数：SnowLuma ' + (g.counters && g.counters.snowluma ? g.counters.snowluma : 0) +
              ' 次，QQ ' + (g.counters && g.counters.qq ? g.counters.qq : 0) + ' 次',
          ),
          h(
            'div',
            { className: 'wt-row' },
            h(
              'button',
              { className: 'wt-btn primary', disabled: st.busy === '立即体检', onClick: function () { post('/action', { type: 'check' }, '立即体检') } },
              st.busy === '立即体检' ? '体检中…' : '立即体检',
            ),
            h('button', { className: 'wt-btn', disabled: !!st.busy, onClick: function () { post('/action', { type: 'start-qq' }, '启动 QQ') } }, '启动 QQ'),
            h('button', { className: 'wt-btn', disabled: !!st.busy, onClick: function () { post('/action', { type: 'restart-snowluma' }, '重启 SnowLuma') } }, '重启 SnowLuma'),
            h('button', { className: 'wt-btn', disabled: st.busy === '立即备份', onClick: function () { post('/action', { type: 'backup', arg: 'daily' }, '立即备份') } }, st.busy === '立即备份' ? '备份中…' : '立即备份'),
          ),
          st.msg ? h('div', { className: 'wt-hint' }, st.msg) : null,
        ),

        h(
          'div',
          { className: 'wt-card' },
          h('div', { className: 'wt-title' }, '自愈'),
          h(
            'div',
            { className: 'wt-row' },
            h('label', { className: 'wt-label' },
              h('input', { type: 'checkbox', checked: !!g.enabled, onChange: function (e) { toggle('guardEnabled', e.target.checked) } }),
              '总开关'),
            h('label', { className: 'wt-label' },
              h('input', { type: 'checkbox', checked: !!g.snowlumaAuto, onChange: function (e) { toggle('snowlumaAuto', e.target.checked) } }),
              'SnowLuma 掉了自动重启'),
            h('label', { className: 'wt-label' },
              h('input', { type: 'checkbox', checked: !!g.qqAuto, onChange: function (e) { toggle('qqAuto', e.target.checked) } }),
              'QQ 掉了自动拉起（会弹登录框）'),
          ),
          h('div', { className: 'wt-hint' }, '体检间隔（秒）看下面「备份与节奏」。'),
        ),

        h(
          'div',
          { className: 'wt-card' },
          h('div', { className: 'wt-title' }, '备份与节奏'),
          h(
            'div',
            { className: 'wt-row' },
            h('label', { className: 'wt-label' },
              h('input', { type: 'checkbox', checked: !!b.enabled, onChange: function (e) { toggle('backupEnabled', e.target.checked) } }),
              '自动备份'),
            h('span', { className: 'wt-label' }, '每天',
              h('input', { className: 'wt-in', defaultValue: b.dailyAt, onBlur: function (e) { post('/config', { dailyAt: e.target.value }, '保存日备份时间') } }),
            ),
            h('span', { className: 'wt-label' }, '每周',
              h('select', { className: 'wt-in', value: String(b.weeklyDow), onChange: function (e) { post('/config', { weeklyDow: e.target.value }, '保存周备份星期') } },
                ['周日', '周一', '周二', '周三', '周四', '周五', '周六'].map(function (n, i) {
                  return h('option', { key: i, value: String(i) }, n)
                }),
              ),
            ),
            h('span', { className: 'wt-label' }, '时刻',
              h('input', { className: 'wt-in', defaultValue: b.weeklyAt, onBlur: function (e) { post('/config', { weeklyAt: e.target.value }, '保存周备份时间') } }),
            ),
            h('span', { className: 'wt-label' }, '体检间隔',
              h('input', { className: 'wt-in', defaultValue: String(g.intervalSec), onBlur: function (e) { post('/config', { intervalSec: e.target.value }, '保存体检间隔') } }),
            ),
          ),
          h('div', { className: 'wt-hint' }, '备份调用 dsh-data\\tools\\maintenance.py，产物照旧落在 C:\\dswork\\dsh-data\\backup。'),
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
