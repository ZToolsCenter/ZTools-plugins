'use strict'

const { CronExpressionParser } = require('cron-parser')

/** Special schedule marker: run once on the first plugin startup of each local day. */
const DAILY_ONCE_SCHEDULE = '@daily-once'

/** Returns the local calendar-day key (YYYY-MM-DD) used to refresh daily schedules. */
function getLocalDayKey(date) {
  const pad = value => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** Returns the next local midnight instant strictly after the supplied date. */
function getNextLocalMidnight(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1, 0, 0, 0, 0)
}

/** True when a schedule value selects the once-per-day first-startup schedule. */
function isDailyOnceSchedule(cron) {
  return typeof cron === 'string' && cron.trim() === DAILY_ONCE_SCHEDULE
}

/**
 * Parses a standard five-field Cron expression with optional parser dates for deterministic scheduling.
 * Null is reserved for manual-only tasks; malformed or non-five-field values return null.
 */
function parseFivePartCron(cron, options = {}) {
  if (cron === null || typeof cron !== 'string') return null
  const normalized = cron.trim()
  if (!normalized || normalized.split(/\s+/).length !== 5) return null
  try {
    return CronExpressionParser.parse(normalized, options)
  } catch {
    return null
  }
}

/** Accepts null for manual-only tasks, the daily-once marker, or a parsed five-field Cron. */
function isValidFivePartCron(cron) {
  return cron === null || isDailyOnceSchedule(cron) || parseFivePartCron(cron) !== null
}

module.exports = {
  DAILY_ONCE_SCHEDULE,
  getLocalDayKey,
  getNextLocalMidnight,
  isDailyOnceSchedule,
  isValidFivePartCron,
  parseFivePartCron
}
