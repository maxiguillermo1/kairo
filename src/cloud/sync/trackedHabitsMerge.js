/**
 * @fileoverview Which habits are tracked, merged habit by habit (audit row 76).
 * @module cloud/sync/trackedHabitsMerge
 *
 * Each habit keeps the time it was last switched on or off, on the phone (`syncTimes`) and in the
 * cloud (`habit_times`). For each habit the newer switch decides, so two phones that switched
 * different habits keep both. The database applies the same rule to uploads
 * (`keep_newer_tracked_habits()`, migration `20261210040000_tracked_habit_times.sql`).
 */
import { HABIT_IDS, isHabitId } from '../../lib/constants/habitsCatalog';

/** The cloud row as `{ ids, syncTimes }`, keeping catalog habits and valid times only. */
export function parseCloudTrackedHabits(row) {
    const ids = (Array.isArray(row?.habit_ids) ? row.habit_ids : []).filter((id) => typeof id === 'string' && isHabitId(id));
    const raw = row?.habit_times && typeof row.habit_times === 'object' && !Array.isArray(row.habit_times) ? row.habit_times : {};
    const syncTimes = {};
    for (const id of HABIT_IDS) {
        const at = Number(raw[id]);
        if (Number.isFinite(at) && at > 0)
            syncTimes[id] = at;
    }
    return { ids, syncTimes };
}

/**
 * Per habit, the cloud's switch wins when it is at least as new as the phone's, and the habit takes
 * its time, as a pulled setting does (§13). A habit neither side switched takes the cloud's place,
 * which is what a pull did before switches had times.
 */
export function mergeTrackedHabits(local, cloud) {
    const ids = [];
    const syncTimes = {};
    for (const id of HABIT_IDS) {
        const here = local.syncTimes[id] ?? 0;
        const there = cloud.syncTimes[id] ?? 0;
        const tracked = there >= here ? cloud.ids.includes(id) : local.ids.includes(id);
        if (tracked)
            ids.push(id);
        if (Math.max(here, there) > 0)
            syncTimes[id] = Math.max(here, there);
    }
    return { ids, syncTimes };
}
