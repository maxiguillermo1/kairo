/**
 * @fileoverview Push local outbox operations to Supabase Postgres.
 * @module cloud/sync/cloudPush
 */
import { logger } from '../../lib/security/logger';
import { getSupabaseClient } from '../supabase/client';
import { moodDeleteTime, peekOutbox, removeFromOutbox } from './syncOutbox';
import { journalNotesSyncEnabled } from './notePolicy';
import { selectAllRows } from './cloudRead';
import { keysOnly } from './cloudTables';
function check({ error }) {
    if (error)
        throw error;
}
/**
 * Rows 11 and 40: upsert the check-offs the cloud lacks, then delete only the ones the user cleared on
 * this device, and only where the cloud row is older than the clearing. A row this device simply
 * doesn't have came from another device and stays. A failure at any point leaves the cloud with at
 * least the rows it had. Each step's error is checked, so a failed op stays queued and is retried.
 */
async function pushHabitSelections(client, userId, selections, removed = []) {
    const now = Date.now();
    const want = [];
    for (const [date, ids] of Object.entries(selections ?? {})) {
        for (const habitId of ids)
            want.push({ user_id: userId, date, habit_id: habitId, updated_at_ms: now });
    }
    const key = (date, habitId) => `${date}|${habitId}`;
    const existing = await selectAllRows(client, 'habit_selections', { userId, ...keysOnly('habit_selections') });
    const have = new Set(existing.map((r) => key(r.date, r.habit_id)));
    const wanted = new Set(want.map((r) => key(r.date, r.habit_id)));
    const toAdd = want.filter((r) => !have.has(key(r.date, r.habit_id)));
    if (toAdd.length > 0)
        check(await client.from('habit_selections').upsert(toAdd, { onConflict: 'user_id,date,habit_id' }));
    for (const r of removed) {
        if (wanted.has(key(r.date, r.habitId)) || !have.has(key(r.date, r.habitId)))
            continue;
        check(await client.from('habit_selections').delete()
            .eq('user_id', userId).eq('date', r.date).eq('habit_id', r.habitId).lt('updated_at_ms', r.at));
    }
}
/**
 * Rows 11 and 40, as for habits: upsert goals and progress, then delete only the goals and progress
 * days the user deleted on this device. A goal another device changed after the deletion stays.
 */
async function pushGoals(client, userId, goals, { removedGoals = [], removedProgress = [] } = {}) {
    if (goals.length > 0) {
        check(await client.from('goals').upsert(goals.map((g) => ({
            user_id: userId,
            id: g.id,
            payload_json: { ...g, history: undefined },
            updated_at_ms: g.updatedAt,
            deleted_at: null,
        })), { onConflict: 'user_id,id' }));
    }
    const progressRows = goals.flatMap((g) => (g.history ?? []).map((h) => ({
        user_id: userId,
        goal_id: g.id,
        date: h.date,
        value: h.value,
        note: h.note ?? '',
        created_at_ms: h.createdAt,
        updated_at_ms: h.createdAt,
    })));
    if (progressRows.length > 0)
        check(await client.from('goal_progress').upsert(progressRows, { onConflict: 'user_id,goal_id,date' }));
    const keptIds = new Set(goals.map((g) => g.id));
    if (removedGoals.length > 0) {
        const cloudGoalIds = new Set((await selectAllRows(client, 'goals', { userId, ...keysOnly('goals') })).map((r) => r.id));
        for (const { id, at } of removedGoals) {
            if (keptIds.has(id))
                continue;
            if (cloudGoalIds.has(id)) {
                const { data, error } = await client.from('goals').delete()
                    .eq('user_id', userId).eq('id', id).lt('updated_at_ms', at).select('id');
                if (error)
                    throw error;
                if (!data?.length)
                    continue;
            }
            // The goal is gone: its progress goes too. A retry after a failure here finds the goal
            // already gone and still clears the progress.
            check(await client.from('goal_progress').delete().eq('user_id', userId).eq('goal_id', id));
        }
    }
    const keptDays = new Set(progressRows.map((p) => `${p.goal_id}|${p.date}`));
    for (const { goalId, date, at } of removedProgress) {
        if (!keptIds.has(goalId) || keptDays.has(`${goalId}|${date}`))
            continue;
        check(await client.from('goal_progress').delete()
            .eq('user_id', userId).eq('goal_id', goalId).eq('date', date).lt('updated_at_ms', at));
    }
}
async function pushOperation(userId, op) {
    const client = getSupabaseClient();
    if (!client)
        throw new Error('Supabase client unavailable');
    switch (op.kind) {
        case 'mood_upsert': {
            // D1: note text leaves the device only while "Sync journal notes" is on.
            const note = (await journalNotesSyncEnabled()) ? op.entry.note : '';
            const { error } = await client.from('mood_entries').upsert({
                user_id: userId,
                date: op.entry.date,
                mood: op.entry.mood,
                note,
                created_at_ms: op.entry.createdAt,
                updated_at_ms: op.entry.updatedAt,
                deleted_at: null,
            }, { onConflict: 'user_id,date' });
            if (error)
                throw error;
            return;
        }
        case 'mood_delete': {
            // The tombstone carries the time of the delete, so other devices order it against edits.
            const deletedAt = moodDeleteTime(op) || Date.now();
            const { error } = await client.from('mood_entries').upsert({
                user_id: userId,
                date: op.date,
                mood: 'F',
                note: '',
                created_at_ms: deletedAt,
                updated_at_ms: deletedAt,
                deleted_at: new Date(deletedAt).toISOString(),
            }, { onConflict: 'user_id,date' });
            if (error)
                throw error;
            return;
        }
        case 'habits_snapshot':
            await pushHabitSelections(client, userId, op.selections, op.removed);
            return;
        case 'tracked_habits_snapshot': {
            const { error } = await client.from('tracked_habits').upsert({ user_id: userId, habit_ids: op.habitIds, updated_at_ms: Date.now() }, { onConflict: 'user_id' });
            if (error)
                throw error;
            return;
        }
        case 'goals_snapshot':
            await pushGoals(client, userId, Object.values(op.record.goalsById ?? {}), op);
            return;
        case 'settings_snapshot': {
            const { error } = await client.from('app_settings').upsert({ user_id: userId, settings_json: op.settings, updated_at_ms: Date.now() }, { onConflict: 'user_id' });
            if (error)
                throw error;
            return;
        }
        case 'tasks_snapshot': {
            const { error } = await client.from('tasks_records').upsert({ user_id: userId, payload_json: op.record, updated_at_ms: Date.now() }, { onConflict: 'user_id' });
            if (error)
                throw error;
            return;
        }
        case 'task_day_snapshot': {
            const { error } = await client.from('task_day_items').upsert({
                user_id: userId,
                date: op.date,
                items_json: op.items,
                updated_at_ms: Date.now(),
            }, { onConflict: 'user_id,date' });
            if (error)
                throw error;
            return;
        }
        case 'insights_timing_snapshot': {
            const { error } = await client.from('insights_reflection_timing').upsert({
                user_id: userId,
                payload_json: op.payload,
                updated_at_ms: Date.now(),
            }, { onConflict: 'user_id' });
            if (error)
                throw error;
            return;
        }
        default:
            return;
    }
}
export async function pushOutboxToCloud(user) {
    const ops = await peekOutbox();
    if (ops.length === 0)
        return { pushed: 0, remaining: 0 };
    const pushedIds = new Set();
    for (const op of ops) {
        try {
            await pushOperation(user.id, op);
            pushedIds.add(op.id);
        }
        catch (e) {
            logger.warn('cloud.sync.push.op_failed', { kind: op.kind, error: e });
        }
    }
    // Remove only what was pushed: ops enqueued during the push must survive.
    await removeFromOutbox(pushedIds);
    return { pushed: pushedIds.size, remaining: ops.length - pushedIds.size };
}
