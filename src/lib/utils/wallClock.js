/**
 * @fileoverview The phone's own clock, for times nothing orders by: ids, backup keys, log and report
 * times, timers. It can be set wrong, so a time a sync merge orders by comes from `nextChangeTime()`
 * (`src/data/sync/changeClock.js`) instead (audit row 86). ESLint keeps `Date.now()` out of the data
 * layers, so each read of the clock there names which of the two it is.
 * @module lib/utils/wallClock
 */
export function wallClockMs() {
    return Date.now();
}
