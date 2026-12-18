/**
 * 纯时间计算：什么时候该跑备份。
 * 这里只做算术，不碰文件、不碰进程，方便单测。
 */

/** 'HH:MM' → {h, m}；非法返回 null */
export function parseHHMM(text) {
  const s = String(text ?? '').trim()
  const m = /^(\d{1,2}):(\d{2})$/.exec(s)
  if (!m) return null
  const h = Number(m[1])
  const min = Number(m[2])
  if (!Number.isFinite(h) || !Number.isFinite(min)) return null
  if (h < 0 || h > 23 || min < 0 || min > 59) return null
  return { h, m: min }
}

/** 某天那一刻的时间戳（本地时区）。 */
export function atTime(day, hhmm) {
  const p = parseHHMM(hhmm)
  if (!p) return null
  const d = new Date(day)
  d.setHours(p.h, p.m, 0, 0)
  return d.getTime()
}

/**
 * 今天这班车到了没、而且今天还没跑过 → true。
 * lastRunAt 是上次成功/尝试的时间戳（0 表示从没跑过）。
 */
export function dueDaily(now, hhmm, lastRunAt) {
  const due = atTime(now, hhmm)
  if (due === null) return false
  if (now < due) return false
  return Number(lastRunAt || 0) < due
}

/**
 * 周任务：weekday 0=周日…6=周六。
 * 只在指定那天的指定时刻之后触发，且本周内没跑过。
 */
export function dueWeekly(now, weekday, hhmm, lastRunAt) {
  const d = new Date(now)
  if (d.getDay() !== Number(weekday)) return false
  const due = atTime(now, hhmm)
  if (due === null) return false
  if (now < due) return false
  return Number(lastRunAt || 0) < due
}

/** 本地日期键：2026-12-18 */
export function dayKey(ts) {
  const d = new Date(ts)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** 人类可读时间 */
export function clockText(ts) {
  if (!ts) return '—'
  const d = new Date(ts)
  const p = (n) => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}
