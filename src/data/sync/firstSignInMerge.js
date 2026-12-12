/**
 * @fileoverview A first sign-in keeps what the device made before it (audit row 41). The restore
 * pulls the account's data first, and pull replaces habits, goals, reminder days and the reminders
 * record with the account's copy. captureLocalBeforeFirstSignIn reads them before the pull, and
 * mergeCapturedIntoLocal adds them back after it, so the device holds the union of both. Sync then
 * uploads that union, which deletes nothing (audit row 40). Mood entries need none of this: pull
 * merges them by date. Settings, the tracked-habits list and insights timing are preferences, so the
 * account's win, except that any habit checked off here stays tracked, as a switch made at sign-in.
 * @module data/sync/firstSignInMerge
 */
import { getAllEntries } from '../storage/moodStorage';
import { getHabitSelectionsRecordSnapshot, mergeHabitSelectionsForSync } from '../storage/habitSelectionsStorage';
import { mergeTrackedHabitsForSync } from '../storage/habitTrackingStorage';
import { getGoals, mergeGoalsForSync } from '../storage/goalsStorage';
import { GOAL_PARTS, goalFieldsTimeOf, goalPartTime } from '../model/goal';
import { getTaskDayIndexSnapshot, getTasksForDate, getTasksRecordSnapshot, mergeTaskDayForSync, replaceTasksRecordForSync, } from '../storage/tasksStorage';
import { habitKey } from '../../cloud/sync/habitMerge';
import { nextChangeTime } from './changeClock';

/** Per date, the account's habit ids, then the device's that the account lacks. */
export function unionSelections(account, device) {
    const out = { ...account };
    for (const [date, ids] of Object.entries(device)) {
        const have = out[date] ?? [];
        out[date] = [...have, ...ids.filter((id) => !have.includes(id))];
    }
    return out;
}

/**
 * The device's check-offs without those changed since they were read (`changedAt`, the times of the
 * phone's queued check-off changes). A change made while the sign-in runs is newer than the read, and
 * the pull kept it, so adding back what was read would undo it (audit row 84).
 */
export function withoutChangedSince(selections, changedAt) {
    const out = {};
    for (const [date, ids] of Object.entries(selections)) {
        const kept = ids.filter((id) => !changedAt.has(habitKey(date, id)));
        if (kept.length > 0)
            out[date] = kept;
    }
    return out;
}

/** The goals or reminders whose id the phone hasn't changed or deleted since they were read (audit row 84). */
export function withoutChangedIds(records, changedAt) {
    return records.filter((record) => !changedAt.has(record.id));
}

/** The account's ids, then the device's that it lacks. */
export function unionIds(account, device) {
    return [...account, ...device.filter((id) => !account.includes(id))];
}

/**
 * Goals by id. A goal on both sides keeps the fields that changed later (row 72: a log doesn't change
 * them) and the later activity time, with every progress day from either side; a day on both keeps
 * its newer entry.
 */
export function unionGoals(account, device) {
    const byId = new Map(account.map((goal) => [goal.id, goal]));
    for (const goal of device) {
        const other = byId.get(goal.id);
        if (!other) {
            byId.set(goal.id, goal);
            continue;
        }
        const newer = goalFieldsTimeOf(goal) > goalFieldsTimeOf(other) ? goal : other;
        const days = new Map();
        for (const entry of [...(other.history ?? []), ...(goal.history ?? [])]) {
            const seen = days.get(entry.date);
            if (!seen || (entry.createdAt ?? 0) > (seen.createdAt ?? 0))
                days.set(entry.date, entry);
        }
        const history = [...days.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
        // Row 77: each part of the goal comes from the side that changed it last.
        const parts = {};
        for (const part of GOAL_PARTS) {
            const from = goalPartTime(goal, part) > goalPartTime(other, part) ? goal : other;
            for (const key of part.keys)
                parts[key] = from[key];
            parts[part.at] = goalPartTime(from, part);
        }
        byId.set(goal.id, { ...newer, ...parts, history, updatedAt: Math.max(goal.updatedAt ?? 0, other.updatedAt ?? 0) });
    }
    return [...byId.values()];
}

/**
 * Row 76: the account's tracked habits, plus each habit checked off on the device, switched on at
 * `now` so it holds against an older switch on the account. One the account already tracks takes the
 * time too: another phone's switch-off from before the sign-in may not have uploaded yet, and it would
 * win over a habit with no time (row 89).
 */
export function trackedAfterFirstSignIn({ ids, syncTimes }, checkedHere, now) {
    return { ids: unionIds(ids, checkedHere), syncTimes: { ...syncTimes, ...Object.fromEntries(checkedHere.map((id) => [id, now])) } };
}

/** A day's reminders: the account's, then the device's that it lacks, by id. */
export function unionDayItems(account, device) {
    const ids = new Set(account.map((item) => item.id));
    return [...account, ...device.filter((item) => !ids.has(item.id))];
}

/** The reminders record: each map gains the device's entries the account lacks. */
export function unionTasksRecord(account, device) {
    const add = (a = {}, d = {}) => ({ ...d, ...a });
    return {
        ...account,
        tasksById: add(account.tasksById, device.tasksById),
        listsById: add(account.listsById, device.listsById),
        tagsById: add(account.tagsById, device.tagsById),
        historyByTaskId: add(account.historyByTaskId, device.historyByTaskId),
    };
}

/** What the device holds before the first sign-in's pull can replace it. */
export async function captureLocalBeforeFirstSignIn() {
    const [entries, selections, goals, tasksRecord, dayIndex] = await Promise.all([
        getAllEntries(),
        getHabitSelectionsRecordSnapshot(),
        getGoals(),
        getTasksRecordSnapshot(),
        getTaskDayIndexSnapshot(),
    ]);
    const days = {};
    for (const date of dayIndex) {
        const items = await getTasksForDate(date);
        if (items.length > 0)
            days[date] = items;
    }
    return { moodCount: Object.keys(entries).length, selections, goals, tasksRecord, days };
}

/** True when the device made anything before signing in, so there is something to upload. */
export function hasLocalData(captured) {
    return (captured.moodCount > 0 ||
        Object.keys(captured.selections).length > 0 ||
        captured.goals.length > 0 ||
        Object.keys(captured.days).length > 0 ||
        Object.keys(captured.tasksRecord?.tasksById ?? {}).length > 0);
}

/**
 * Adds back what the device held before the pull. The writes queue nothing; the caller uploads. Each
 * merge runs under its store's write lock on what the phone holds then, and leaves out what the phone
 * changed since the capture, so a change made while the sign-in runs stays (audit row 84).
 */
export async function mergeCapturedIntoLocal(captured) {
    const checkedHere = [...new Set(Object.values(captured.selections).flat())];
    await mergeHabitSelectionsForSync((selections, changedAt) => unionSelections(selections, withoutChangedSince(captured.selections, changedAt)));
    const now = nextChangeTime();
    await mergeTrackedHabitsForSync((tracked) => trackedAfterFirstSignIn(tracked, checkedHere, now));
    await mergeGoalsForSync((goals, removedAt) => unionGoals(goals, withoutChangedIds(captured.goals, removedAt)));
    await replaceTasksRecordForSync(unionTasksRecord(await getTasksRecordSnapshot(), captured.tasksRecord));
    for (const [date, items] of Object.entries(captured.days))
        await mergeTaskDayForSync(date, (current, changedAt) => unionDayItems(current, withoutChangedIds(items, changedAt)));
}
