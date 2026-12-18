/**
 * 面板 HTTP 接口的信任栅栏（与 dsh-memory-core 同一套做法）
 * ============================================================================
 * webServer.register 只负责路由，不做鉴权；这里先过宿主 connection：
 *   - 回环/Bind/trustedHosts 之外的 Host、Origin → 403
 *   - 没有有效登录态 → 宿主给的码
 *   - connection 服务缺失或异常 → fail-closed（拒绝），绝不 fail-open
 * ============================================================================
 */

export function createTrustFence(ctx, { reply, tag = 'watchtower' } = {}) {
  const send = reply ?? ((res, code, obj) => {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(obj))
  })
  let warned = false

  const connectionOf = () => {
    try {
      return ctx?.get?.('connection') ?? ctx?.connection
    } catch {
      return undefined
    }
  }

  function isLoopbackReq(req) {
    const host = String(req?.headers?.host ?? '').toLowerCase()
    const h = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0]
    return h === '127.0.0.1' || h === 'localhost' || h === '[::1]' || h === '::1'
  }

  function isTrustedReq(req) {
    if (isLoopbackReq(req)) return true
    const conn = connectionOf()
    if (conn && typeof conn.isTrusted === 'function') {
      try {
        return conn.isTrusted(req) === true
      } catch {
        return false
      }
    }
    return false
  }

  return function rejected(req, res) {
    if (!isTrustedReq(req)) {
      send(res, 403, { error: 'untrusted origin' })
      return true
    }
    const conn = connectionOf()
    if (!conn || typeof conn.requestRejection !== 'function') {
      if (!warned) {
        warned = true
        ctx?.logger?.warn?.(`[${tag}] connection 服务不可用：面板接口按 fail-closed 拒绝访问`)
      }
      send(res, 503, { error: 'trust fence unavailable' })
      return true
    }
    try {
      const code = conn.requestRejection(req)
      // 宿主返回 falsy（undefined/null/false/0）一律算放行；只有给了真值才是拒绝码
      if (!code) return false
      res.writeHead(typeof code === 'number' ? code : 403)
      res.end()
      return true
    } catch (error) {
      if (!warned) {
        warned = true
        ctx?.logger?.warn?.(`[${tag}] 信任栅栏异常：${error?.message ?? error}`)
      }
      send(res, 503, { error: 'trust fence error' })
      return true
    }
  }
}
