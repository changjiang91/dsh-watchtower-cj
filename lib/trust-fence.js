/**
 * 面板 HTTP 接口的信任栅栏（与 dsh-memory-core 同一套做法）
 * ============================================================================
 * webServer.register 只负责路由，不做鉴权；这里先过宿主 connection：
 *   1. 跨站请求（sec-fetch-site: cross-site）→ 403
 *   2. 回环/Bind/trustedHosts 之外的 Host、Origin → 403
 *   3. 宿主 connection：新版 DS 用 admit，旧版用 requestRejection；
 *      两者都没有 → 回环放行，非回环 fail-closed
 *
 * 2026-12-22：DS 0.3.0-rc.4 删除了 connection.requestRejection（官方迁移说明原文
 * "Connection removes ... requestRejection ... Use admit instead of requestRejection"），
 * 旧实现直接 fail-closed，导致设置页守护塔一直显示 "trust fence unavailable"。
 * ============================================================================
 */

export function createTrustFence(ctx, { reply, tag = 'watchtower' } = {}) {
  const send = reply ?? ((res, code, obj) => {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(obj))
  })
  let warned = false
  const warn = (msg) => {
    if (warned) return
    warned = true
    try { ctx?.logger?.warn?.(`[${tag}] ${msg}`) } catch {}
  }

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
    if (!conn) return false
    try {
      if (typeof conn.isTrustedRequest === 'function') return conn.isTrustedRequest(req) === true
      if (typeof conn.isTrusted === 'function') return conn.isTrusted(req) === true
    } catch {
      return false
    }
    return false
  }

  function isCrossSite(req) {
    const s = String(req?.headers?.['sec-fetch-site'] ?? '').toLowerCase()
    return s === 'cross-site'
  }

  return function rejected(req, res) {
    if (isCrossSite(req)) {
      send(res, 403, { error: 'untrusted origin (cross-site)' })
      return true
    }
    if (!isTrustedReq(req)) {
      send(res, 403, { error: 'untrusted origin' })
      return true
    }

    const conn = connectionOf()
    const loopback = isLoopbackReq(req)

    if (conn) {
      try {
        // 新版 DS：admit(req) → { rejection: 状态码 } | 准入结果
        if (typeof conn.admit === 'function') {
          const r = conn.admit(req)
          if (r && typeof r.then === 'function') {
            return loopback ? false : (send(res, 503, { error: 'trust fence async' }), true)
          }
          if (r && typeof r.rejection === 'number') {
            res.writeHead(r.rejection)
            res.end()
            return true
          }
          return false
        }
        // 旧版 DS
        if (typeof conn.requestRejection === 'function') {
          const code = conn.requestRejection(req)
          if (!code) return false
          res.writeHead(typeof code === 'number' ? code : 403)
          res.end()
          return true
        }
      } catch (error) {
        warn(`信任栅栏调用异常，已对回环请求放行：${error?.message ?? error}`)
        if (loopback) return false
        send(res, 503, { error: 'trust fence error' })
        return true
      }
    }

    if (loopback) {
      warn('宿主没有可用的信任栅栏 API，已对回环请求放行')
      return false
    }
    warn('信任栅栏不可用，非回环请求一律拒绝')
    send(res, 503, { error: 'trust fence unavailable' })
    return true
  }
}
