/**
 * @fileoverview The time a change is stamped with, which orders it against other phones' changes
 * (audit row 86, docs/engineering/SYNC_DESIGN.md §34).
 *
 * Sync keeps the newer of two changes to the same thing by the time each phone stamped on it. A phone
 * whose clock runs behind, or was set back after running ahead, stamped its change earlier than a
 * change it already showed, so the next sync undid the person's latest choice. This is a hybrid
 * logical clock (Kulkarni et al., "Logical Physical Clocks", OPODIS 2014, §3.3), kept as one number of
 * milliseconds: the phone remembers the latest change time it has stamped or taken in from the cloud,
 * and a new change takes the later of its clock and one past that. So a change made after the phone
 * saw another orders after it, whatever the clocks read. Changes neither phone saw keep the order of
 * their clocks, as before. The latest time is kept at `kairo.sync.changeClock.v1` across launches.
 * @module data/sync/changeClock
 */
import { storage } from '../storage/asyncStorage';
import { logger } from '../../lib/security/logger';

export const CHANGE_CLOCK_KEY = 'kairo.sync.changeClock.v1';
/**
 * No phone's clock reads past 2200, so a later time is a damaged value. Taking one in would lift every
 * later change on every phone past it. A time from a clock set years ahead still counts.
 */
const LATEST_PLAUSIBLE = Date.UTC(2200, 0, 1);

/** The latest change time this phone has stamped or seen. */
let latest = 0;
let loaded = false;
let loading = null;

const plausible = (t) => Number.isSafeInteger(t) && t < LATEST_PLAUSIBLE;

function save() {
    // Until the kept time has loaded, a save could replace it with a lower one; the load saves after it merges.
    if (!loaded)
        return;
    storage.setItem(CHANGE_CLOCK_KEY, String(latest)).catch((error) => logger.warn('sync.changeClock.save_failed', { error }));
}

/** The time of a change made now: the phone's clock, or one past the latest change time it has stamped or seen. */
export function nextChangeTime() {
    latest = Math.max(Date.now(), latest + 1);
    save();
    return latest;
}

/**
 * Change times the phone took in from the cloud, as numbers or as text. Every change it makes after
 * orders after the latest of them. Saves at most once, however many there are.
 */
export function noteChangeTimesSeen(times) {
    let seen = latest;
    for (const time of times) {
        const at = Number(time);
        if (plausible(at))
            seen = Math.max(seen, at);
    }
    if (seen === latest)
        return;
    latest = seen;
    save();
}

/** Loads the time kept by earlier launches. The persistence bootstrap awaits it before any write. */
export function loadChangeClock() {
    loading ??= (async () => {
        try {
            const kept = Number(await storage.getItem(CHANGE_CLOCK_KEY));
            if (plausible(kept))
                latest = Math.max(latest, kept);
        }
        catch (error) {
            logger.warn('sync.changeClock.load_failed', { error });
        }
        loaded = true;
        save();
    })();
    return loading;
}

/** @internal Jest only: a phone that has stamped and seen nothing, its kept time not loaded. */
export function resetChangeClockForTests() {
    latest = 0;
    loaded = false;
    loading = null;
}
