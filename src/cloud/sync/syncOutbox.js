/**
 * @fileoverview Durable outbox for pending cloud sync operations.
 * @module cloud/sync/syncOutbox
 */
import { storage } from '../../data/storage/asyncStorage';
import { logger } from '../../lib/security/logger';
import { moodTimeOf, noteTimeOf } from '../../data/model/entry';
import { wallClockMs } from '../../lib/utils/wallClock';

const OUTBOX_KEY = 'kairo.sync.outbox';
const OUTBOX_CORRUPT_PREFIX = 'kairo.sync.outbox.corrupt.';

let memoryOutbox = null;
let loadPromise = null;
let writeTail = Promise.resolve();

function newOpId() {
    return `${wallClockMs()}-${Math.random().toString(36).slice(2, 10)}`;
}

async function quarantineCorruptOutbox(raw) {
    const backupKey = `${OUTBOX_CORRUPT_PREFIX}${wallClockMs()}`;
    try {
        if (raw) {
            await storage.setItem(backupKey, raw);
        }
    }
    catch (e) {
        logger.warn('sync.outbox.quarantine_failed', { error: e });
    }
    memoryOutbox = [];
    try {
        await storage.removeItem(OUTBOX_KEY);
    }
    catch {
        /* best effort */
    }
}

async function loadOutbox() {
    if (memoryOutbox)
        return memoryOutbox;
    if (loadPromise)
        return loadPromise;
    loadPromise = (async () => {
        try {
            const raw = await storage.getItem(OUTBOX_KEY);
            if (!raw) {
                memoryOutbox = [];
                return memoryOutbox;
            }
            const parsed = JSON.parse(raw);
            memoryOutbox = Array.isArray(parsed) ? parsed : [];
            if (!Array.isArray(parsed)) {
                await quarantineCorruptOutbox(raw);
            }
            return memoryOutbox;
        }
        catch (e) {
            logger.warn('sync.outbox.corrupt', { error: e });
            const raw = await storage.getItem(OUTBOX_KEY).catch(() => null);
            await quarantineCorruptOutbox(raw);
            return memoryOutbox;
        }
        finally {
            loadPromise = null;
        }
    })();
    return loadPromise;
}

function withOutboxWriteLock(fn) {
    const run = writeTail.then(fn, fn);
    writeTail = run.catch(() => undefined);
    return run;
}

async function persistOutbox(ops) {
    memoryOutbox = ops;
    await storage.setItem(OUTBOX_KEY, JSON.stringify(ops));
}

/** One item per key, keeping the one with the latest `at`. */
function latestByKey(items, key) {
    const byKey = new Map();
    for (const item of items) {
        const k = key(item);
        if (!byKey.has(k) || byKey.get(k).at <= item.at)
            byKey.set(k, item);
    }
    return [...byKey.values()];
}

/**
 * A newer goals snapshot replaces the queued one but keeps the goals the older one removed, minus
 * any the newer state holds again. Push deletes only these (audit row 40).
 */
function carryRemovals(previous, next) {
    if (next.kind === 'goals_snapshot') {
        const goals = next.record?.goalsById ?? {};
        const removedGoals = latestByKey([...(previous.removedGoals ?? []), ...(next.removedGoals ?? [])], (r) => r.id);
        return { ...next, removedGoals: removedGoals.filter((r) => !goals[r.id]) };
    }
    return next;
}

/**
 * A later op for a day replaces the queued one, but keeps the queued one's note and grade where they
 * are newer, as the cloud would had both gone up. That happens after a delete. It cleared the note as
 * of its time (decision 20), and it carries the grade it removed (row 71). A save queued after it
 * that didn't change them, such as a note saved from an editor opened before the delete (row 85), or a
 * copy of that save queued again, must keep the clearing and the grade.
 */
function laterMoodOp(previous, op) {
    if (op.kind === 'mood_delete')
        return op;
    const earlierNote = previous.kind === 'mood_delete'
        ? { note: '', at: moodDeleteTime(previous) }
        : { note: previous.entry.note, at: noteTimeOf(previous.entry) };
    const earlierGrade = previous.kind === 'mood_delete'
        ? previous.grade && { mood: previous.grade.mood, at: previous.grade.moodAt ?? 0 }
        : { mood: previous.entry.mood, at: moodTimeOf(previous.entry) };
    let entry = op.entry;
    if (noteTimeOf(entry) < earlierNote.at)
        entry = { ...entry, note: earlierNote.note, noteAt: earlierNote.at };
    if (earlierGrade && moodTimeOf(entry) < earlierGrade.at)
        entry = { ...entry, mood: earlierGrade.mood, moodAt: earlierGrade.at };
    return entry === op.entry ? op : { ...op, entry };
}

/** Coalesce mood ops for the same date, and habit and reminder changes to the same record: the latest stays. */
function coalesceOps(ops) {
    const moodByDate = new Map();
    const habitByKey = new Map();
    const reminderById = new Map();
    const settingByKey = new Map();
    const snapshotKinds = new Set([
        'tracked_habits_snapshot',
        'goals_snapshot',
        'tasks_snapshot',
        'insights_timing_snapshot',
        // One removal does the work of any number: push decides at its own time whether it runs.
        'notes_removal',
    ]);
    const latestSnapshot = new Map();
    const ordered = [];
    for (const op of ops) {
        if (op.kind === 'mood_upsert' || op.kind === 'mood_delete') {
            const date = op.kind === 'mood_delete' ? op.date : op.entry.date;
            const previous = moodByDate.get(date);
            moodByDate.set(date, previous ? laterMoodOp(previous, op) : op);
            continue;
        }
        if (op.kind === 'habit_change') {
            const key = `${op.date}|${op.habitId}`;
            if (!habitByKey.has(key) || habitByKey.get(key).at <= op.at)
                habitByKey.set(key, op);
            continue;
        }
        if (op.kind === 'reminder_change') {
            if (!reminderById.has(op.itemId) || reminderById.get(op.itemId).at <= op.at)
                reminderById.set(op.itemId, op);
            continue;
        }
        if (op.kind === 'setting_change') {
            if (!settingByKey.has(op.key) || settingByKey.get(op.key).at <= op.at)
                settingByKey.set(op.key, op);
            continue;
        }
        if (snapshotKinds.has(op.kind)) {
            const previous = latestSnapshot.get(op.kind);
            latestSnapshot.set(op.kind, previous ? carryRemovals(previous, op) : op);
            continue;
        }
        ordered.push(op);
    }
    return [
        ...ordered,
        ...moodByDate.values(),
        ...habitByKey.values(),
        ...reminderById.values(),
        ...settingByKey.values(),
        ...latestSnapshot.values(),
    ];
}

function toSyncOperation(op) {
    return {
        ...op,
        id: op.id ?? newOpId(),
        enqueuedAtMs: op.enqueuedAtMs ?? wallClockMs(),
    };
}

/** When a queued mood delete happened. Ops queued before `deletedAt` existed fall back to enqueue time. */
export function moodDeleteTime(op) {
    return op.deletedAt ?? op.enqueuedAtMs ?? 0;
}

export async function enqueueSyncOperation(op) {
    await enqueueSyncOperationsBatch([op]);
}

/** One outbox load + persist for many ops (avoids O(n) disk writes on first sign-in snapshot). */
export async function enqueueSyncOperationsBatch(batch) {
    if (batch.length === 0)
        return;
    await withOutboxWriteLock(async () => {
        const full = batch.map(toSyncOperation);
        const current = await loadOutbox();
        const next = coalesceOps([...current, ...full]);
        await persistOutbox(next);
    });
}

export async function peekOutbox() {
    return loadOutbox();
}

/**
 * Removes the ops with these ids, reading the outbox inside the lock so ops enqueued
 * while the caller was busy (e.g. during a network push) are kept.
 */
export async function removeFromOutbox(ids) {
    if (ids.size === 0)
        return;
    await withOutboxWriteLock(async () => {
        const current = await loadOutbox();
        const next = current.filter((op) => !ids.has(op.id));
        if (next.length !== current.length)
            await persistOutbox(next);
    });
}
export async function clearOutbox() {
    await withOutboxWriteLock(async () => {
        memoryOutbox = [];
        await storage.removeItem(OUTBOX_KEY);
    });
}

/** @internal Jest */
export function resetSyncOutboxForTests() {
    memoryOutbox = null;
    loadPromise = null;
    writeTail = Promise.resolve();
}
