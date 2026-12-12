import { appendLaunchLine, createLaunchLog, parseLaunchLog, LAUNCH_LOG_KEEP } from './launchLog';

const timing = { startTime: 100, initializeRuntimeStart: 140, executeJavaScriptBundleEntryPointStart: 300, endTime: 520 };

function harness({ enabled = true, existing = null, failWrite = false } = {}) {
    const frames = [];
    const writes = [];
    let now = 900;
    const log = createLaunchLog({
        enabled,
        revision: 'abc1234',
        readText: async () => existing,
        writeText: async (text) => {
            if (failWrite) throw new Error('disk full');
            writes.push(text);
        },
        performanceNow: () => now,
        wallClock: () => 1_765_000_000_000,
        startupTiming: () => timing,
        afterNextFrame: (fn) => frames.push(fn),
    });
    return {
        log,
        writes,
        frames,
        setNow: (value) => {
            now = value;
        },
        flushFrame: async () => {
            const fn = frames.shift();
            await fn();
        },
    };
}

describe('launch log lines', () => {
    it('keeps the newest lines up to the limit', () => {
        let text = null;
        for (let i = 0; i < LAUNCH_LOG_KEEP + 5; i++) text = appendLaunchLine(text, { v: 1, at: i });
        const entries = parseLaunchLog(text);
        expect(entries).toHaveLength(LAUNCH_LOG_KEEP);
        expect(entries[0].at).toBe(5);
        expect(entries[entries.length - 1].at).toBe(LAUNCH_LOG_KEEP + 4);
        expect(text.endsWith('\n')).toBe(true);
    });

    it('skips lines that are not launch records', () => {
        const text = ['{"v":1,"at":1}', 'not json', '', '{"v":2,"at":2}', '[1]', '{"v":1,"at":3}'].join('\n');
        expect(parseLaunchLog(text).map((e) => e.at)).toEqual([1, 3]);
        expect(parseLaunchLog(null)).toEqual([]);
    });
});

describe('first Today frame', () => {
    it('writes one record, at the frame after layout, with the startup times', async () => {
        const h = harness();
        h.log.markTodayLaidOut();
        expect(h.writes).toHaveLength(0);
        h.setNow(1234);
        await h.flushFrame();
        const [entry] = parseLaunchLog(h.writes[0]);
        expect(entry).toEqual({ v: 1, at: 1_765_000_000_000, revision: 'abc1234', drawnMs: 1234, rn: timing });
    });

    it('records only the first Today of a launch', async () => {
        const h = harness();
        h.log.markTodayLaidOut();
        h.log.markTodayLaidOut();
        await h.flushFrame();
        h.log.markTodayLaidOut();
        expect(h.frames).toHaveLength(0);
        expect(h.writes).toHaveLength(1);
    });

    it('appends to what the phone already holds', async () => {
        const h = harness({ existing: '{"v":1,"at":7}\n' });
        h.log.markTodayLaidOut();
        await h.flushFrame();
        expect(parseLaunchLog(h.writes[0]).map((e) => e.at)).toEqual([7, 1_765_000_000_000]);
    });

    it('does nothing in a build without the log', async () => {
        const h = harness({ enabled: false });
        h.log.markTodayLaidOut();
        expect(h.frames).toHaveLength(0);
        expect(h.writes).toHaveLength(0);
    });

    it('a failed write does not throw into the app', async () => {
        const h = harness({ failWrite: true });
        h.log.markTodayLaidOut();
        await expect(h.flushFrame()).resolves.toBeUndefined();
    });
});
