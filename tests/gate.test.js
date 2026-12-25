import test from 'node:test'
import assert from 'node:assert/strict'
import { getLocalDateParts, pickDailySlot, shouldRunNow } from '../src/gate.js'
import { loadConfig } from '../src/config.js'

test('pickDailySlot is deterministic for same date and seed and stays within window', () => {
  const a = pickDailySlot('2026-12-25', 'seed-1', 9, 20)
  const b = pickDailySlot('2026-12-25', 'seed-1', 9, 20)
  assert.deepEqual(a, b)
  assert.ok(a.hour >= 9 && a.hour <= 20)
  assert.ok(a.minute >= 0 && a.minute <= 59)
})

test('pickDailySlot avoids repeating recent hours from previous days', () => {
  const recentHours = []
  for (let day = 1; day <= 12; day += 1) {
    const dateKey = `2026-12-${String(day).padStart(2, '0')}`
    const slot = pickDailySlot(dateKey, 'non-repeat-test', 9, 20, recentHours)
    if (recentHours.length > 0) {
      assert.notEqual(
        slot.hour,
        recentHours[recentHours.length - 1],
        `day ${day} repeated immediately previous hour ${slot.hour}`,
      )
    }
    if (recentHours.length > 1) {
      assert.notEqual(
        slot.hour,
        recentHours[recentHours.length - 2],
        `day ${day} repeated hour from two days ago ${slot.hour}`,
      )
    }
    recentHours.push(slot.hour)
  }
})

test('shouldRunNow skips when already posted today unless forcePost is true', () => {
  const now = new Date('2026-12-25T10:00:00Z') // 15:30 IST
  const config = {
    timezone: 'Asia/Kolkata',
    windowStartHour: 9,
    windowEndHour: 20,
    scheduleSalt: 's1',
    forcePost: false,
  }
  const skipped = shouldRunNow(now, { lastPostedDate: '2026-12-25', recentSlotHours: [] }, config)
  assert.equal(skipped.run, false)
  assert.equal(skipped.reason, 'already_posted_today')

  const forced = shouldRunNow(now, { lastPostedDate: '2026-12-25', recentSlotHours: [] }, {
    ...config,
    forcePost: true,
  })
  assert.equal(forced.run, true)
  assert.equal(forced.reason, 'forced')
})

test('shouldRunNow respects random daily slot and catch-up guard at windowEndHour', () => {
  const config = {
    timezone: 'Asia/Kolkata',
    windowStartHour: 9,
    windowEndHour: 20,
    scheduleSalt: 'salt-xyz',
    forcePost: false,
  }
  const slot = pickDailySlot('2026-12-26', 'salt-xyz', 9, 20, [])
  const local = getLocalDateParts(new Date('2026-12-26T03:30:00Z'), 'Asia/Kolkata')
  assert.equal(local.dateKey, '2026-12-26')
  assert.equal(local.hour, 9)

  // Just before slot (if slot hour > 9)
  if (slot.hour > 9) {
    const earlierUtc = new Date(Date.UTC(2026, 11, 26, slot.hour - 1 - 5, 0) - 30 * 60_000)
    const before = shouldRunNow(earlierUtc, { lastPostedDate: null, recentSlotHours: [] }, config)
    assert.equal(before.run, false)
    assert.equal(before.reason, 'before_daily_slot')
  }

  // Catch-up at windowEndHour (20:30 IST = 15:00 UTC)
  const endTick = new Date('2026-12-26T15:00:00Z')
  const catchup = shouldRunNow(endTick, { lastPostedDate: null, recentSlotHours: [] }, config)
  assert.equal(catchup.run, true)
  assert.ok(['daily_slot_reached', 'window_end_catchup'].includes(catchup.reason))
})

test('shouldRunNow returns waitDelayMs inside the slot tick for random minute timing', () => {
  const config = {
    timezone: 'Asia/Kolkata',
    windowStartHour: 9,
    windowEndHour: 20,
    scheduleSalt: 'minute-seed',
    forcePost: false,
  }
  const slot = pickDailySlot('2026-12-27', 'minute-seed', 9, 20, [])
  // Build a Date matching slot.hour:00 IST (subtract 5h30m from UTC)
  const slotStartUtc = new Date(Date.UTC(2026, 11, 27, slot.hour, 0) - (5 * 60 + 30) * 60_000)
  const decision = shouldRunNow(slotStartUtc, { lastPostedDate: null, recentSlotHours: [] }, config)
  assert.equal(decision.run, true)
  assert.ok(decision.waitDelayMs >= 0 && decision.waitDelayMs <= 20 * 60_000)
})

test('loadConfig sets forcePost automatically when redditOnly is enabled', () => {
  const cfg = loadConfig({ REDDIT_ONLY: 'true', FORCE_POST: 'false' }, [])
  assert.equal(cfg.redditOnly, true)
  assert.equal(cfg.forcePost, true)
})
