import crypto from 'node:crypto'

const MAX_MINUTE_JITTER = 20

export function getLocalDateParts(date = new Date(), timezone = 'Asia/Kolkata') {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })

  const parts = Object.fromEntries(
    formatter
      .formatToParts(date)
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, part.value]),
  )

  return {
    dateKey: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
  }
}

export function pickDailySlot(
  dateKey,
  seed = 'ai-social-pulse',
  startHour = 9,
  endHour = 20,
  recentSlotHours = [],
) {
  const lo = Math.min(startHour, endHour)
  const hi = Math.max(startHour, endHour)
  const allHours = []
  for (let h = lo; h <= hi; h += 1) {
    allHours.push(h)
  }

  // Avoid repeating either of the previous 2 days' hours whenever enough hours exist.
  const avoid = new Set(recentSlotHours.slice(-2))
  const eligibleHours = allHours.length > 3 ? allHours.filter((h) => !avoid.has(h)) : allHours
  const pool = eligibleHours.length > 0 ? eligibleHours : allHours

  const digest = crypto.createHash('sha256').update(`${dateKey}:${seed}`).digest()
  const hourIndex = digest.readUInt32BE(0) % pool.length
  const minute = digest.readUInt32BE(4) % 60
  const jitterMinutes = digest.readUInt32BE(8) % (MAX_MINUTE_JITTER + 1)

  return {
    hour: pool[hourIndex],
    minute,
    jitterMinutes,
  }
}

export function shouldRunNow(now = new Date(), history = {}, config = {}) {
  const timezone = config.timezone || 'Asia/Kolkata'
  const startHour = config.windowStartHour ?? 9
  const endHour = config.windowEndHour ?? 20
  const seed = config.scheduleSalt || 'ai-social-pulse'
  const local = getLocalDateParts(now, timezone)
  const slot = pickDailySlot(local.dateKey, seed, startHour, endHour, history.recentSlotHours || [])

  if (config.forcePost) {
    return {
      run: true,
      reason: 'forced',
      dateKey: local.dateKey,
      slot,
      waitDelayMs: 0,
    }
  }

  if (history.lastPostedDate === local.dateKey) {
    return {
      run: false,
      reason: 'already_posted_today',
      dateKey: local.dateKey,
      slot,
      waitDelayMs: 0,
    }
  }

  if (local.hour > slot.hour || (local.hour === slot.hour && local.minute >= slot.minute)) {
    const jitter = local.hour === slot.hour ? Math.min(slot.jitterMinutes, MAX_MINUTE_JITTER) : 0
    return {
      run: true,
      reason: local.hour >= endHour ? 'window_end_catchup' : 'daily_slot_reached',
      dateKey: local.dateKey,
      slot,
      waitDelayMs: jitter * 60_000,
    }
  }

  if (local.hour === slot.hour) {
    const deltaMin = Math.min(MAX_MINUTE_JITTER, Math.max(0, slot.minute - local.minute))
    if (deltaMin <= MAX_MINUTE_JITTER) {
      return {
        run: true,
        reason: 'daily_slot_reached',
        dateKey: local.dateKey,
        slot,
        waitDelayMs: deltaMin * 60_000,
      }
    }
  }

  if (local.hour >= endHour) {
    return {
      run: true,
      reason: 'window_end_catchup',
      dateKey: local.dateKey,
      slot,
      waitDelayMs: 0,
    }
  }

  return {
    run: false,
    reason: 'before_daily_slot',
    dateKey: local.dateKey,
    slot,
    waitDelayMs: 0,
  }
}
