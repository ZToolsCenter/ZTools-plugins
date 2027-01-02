'use strict'

const { invoke } = require('./task-service')

/** Creates the constrained application API that exposes scheduler state but no scheduler internals. */
function createAppApi(scheduler, hostScheduler = null) {
  return {
    /** Returns the authoritative current scheduler status through the standard Result envelope. */
    getSchedulerStatus() {
      return invoke(() => scheduler.getStatus())
    },

    /** Bridges scheduler status pushes and returns the scheduler's idempotent unsubscribe callback. */
    subscribeSchedulerStatus(listener) {
      return scheduler.subscribe(listener)
    },

    /** Reports whether ZTools host scheduling is available and which scheduled tasks still need syncing. */
    getHostScheduleState() {
      if (!hostScheduler) {
        return invoke(() => ({ available: false, managedTaskIds: [], unscheduledTaskIds: [] }))
      }
      return invoke(() => hostScheduler.getState())
    },

    /** Requests ZTools confirmation and host registration for every unscheduled local task. */
    syncHostSchedules() {
      if (!hostScheduler) {
        return invoke(() => ({
          available: false,
          synced: 0,
          cancelled: false,
          failed: 0,
          state: { available: false, managedTaskIds: [], unscheduledTaskIds: [] }
        }))
      }
      return invoke(() => hostScheduler.syncPending())
    }
  }
}

module.exports = { createAppApi }
