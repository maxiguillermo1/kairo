/**
 * @fileoverview The phone's own record of how long each launch took to draw Today (ship-bar gate 3).
 *
 * Only builds made with `KAIRO_LAUNCH_LOG=1` keep it (`npm run phone` sets it). Each cold launch
 * appends one line of times to `Documents/launch-log.jsonl`, which `npm run phone` copies off the
 * phone and summarizes. Times only: no entry, note, setting or account data.
 *
 * "Drawn" is the first frame after Today's first layout, the in-app counterpart of the Simulator
 * harness's title check (`scripts/release-measure/is_today.py`).
 * @module perf/launchLog
 */
import Constants from 'expo-constants';
import * as FileSystem from 'expo-file-system/legacy';
import { afterNextFrame } from '../lib/utils/afterNextFrame';
import { wallClockMs } from '../lib/utils/wallClock';
import { logger } from '../security';

export const LAUNCH_LOG_FILE = 'launch-log.jsonl';
export const LAUNCH_LOG_KEEP = 200;

function isLaunchRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && value.v === 1 && Number.isFinite(value.at);
}

export function parseLaunchLog(text) {
    if (typeof text !== 'string') return [];
    const entries = [];
    for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        try {
            const value = JSON.parse(line);
            if (isLaunchRecord(value)) entries.push(value);
        } catch {
            // A torn last line from a killed write: the next launch's record still lands.
        }
    }
    return entries;
}

export function appendLaunchLine(text, entry, keep = LAUNCH_LOG_KEEP) {
    const lines = parseLaunchLog(text).map((e) => JSON.stringify(e));
    lines.push(JSON.stringify(entry));
    return `${lines.slice(-keep).join('\n')}\n`;
}

export function createLaunchLog({ enabled, revision, readText, writeText, performanceNow, wallClock, startupTiming, afterNextFrame: nextFrame }) {
    let marked = false;
    async function record() {
        const drawnMs = performanceNow();
        const entry = { v: 1, at: wallClock(), revision, drawnMs, rn: startupTiming() };
        try {
            await writeText(appendLaunchLine(await readText(), entry));
        } catch (error) {
            logger.warn('launchLog.writeFailed', { errorName: error?.name ?? 'Error' });
        }
    }
    return {
        markTodayLaidOut() {
            if (!enabled || marked) return;
            marked = true;
            nextFrame(record);
        },
    };
}

/** React Native's own startup marks, on the same clock as `performance.now()`. Null where absent. */
function readStartupTiming() {
    try {
        const t = globalThis.performance?.rnStartupTiming;
        if (!t) return null;
        const pick = (n) => (Number.isFinite(n) && n > 0 ? n : null);
        return {
            startTime: pick(t.startTime),
            initializeRuntimeStart: pick(t.initializeRuntimeStart),
            executeJavaScriptBundleEntryPointStart: pick(t.executeJavaScriptBundleEntryPointStart),
            endTime: pick(t.endTime),
        };
    } catch {
        return null;
    }
}

const extra = Constants.expoConfig?.extra ?? {};
const fileUri = () => `${FileSystem.documentDirectory}${LAUNCH_LOG_FILE}`;

export const launchLog = createLaunchLog({
    enabled: extra.launchLog === true && !!FileSystem.documentDirectory,
    revision: typeof extra.revision === 'string' ? extra.revision : null,
    readText: async () => {
        try {
            return await FileSystem.readAsStringAsync(fileUri());
        } catch {
            return null;
        }
    },
    writeText: (text) => FileSystem.writeAsStringAsync(fileUri(), text),
    performanceNow: () => globalThis.performance.now(),
    wallClock: wallClockMs,
    startupTiming: readStartupTiming,
    afterNextFrame,
});
