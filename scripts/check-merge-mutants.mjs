#!/usr/bin/env node
/**
 * Ship bar gate 1: every rule in pull's merge modules, the models whose times they compare, a first
 * sign-in's merge and push's rows is pinned by a unit test.
 *
 * Mutation testing. For each module below, every comparison, logical operator, Math.min/max, boolean
 * and negation is flipped one at a time, and the module's unit tests run against each flipped copy.
 * A mutant is killed when a test fails. One that survives is a rule no test checks, or a change with
 * no effect any input can show; the second kind is listed in EQUIVALENT with the reason. The script
 * exits 1 if any mutant survives unlisted, or if a listed one no longer exists.
 *
 * It works on a copy of the working tree in the temp folder, so the tree itself is never changed and
 * other test runs can go on. `??` isn't flipped to `||`: they differ only for 0, '' and false, which
 * these operands never are, and all 19 such mutants were equivalent on 2026-12-10.
 *
 * Usage: node scripts/check-merge-mutants.mjs   (npm run check:mutants, about ten minutes)
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

const MODULES = [
    ['src/cloud/sync/moodMerge.js', 'src/cloud/sync/moodMerge.test.js'],
    ['src/cloud/sync/reminderMerge.js', 'src/cloud/sync/reminderMerge.test.js'],
    ['src/cloud/sync/goalMerge.js', 'src/cloud/sync/goalMerge.test.js'],
    ['src/cloud/sync/habitMerge.js', 'src/cloud/sync/habitMerge.test.js'],
    ['src/cloud/sync/trackedHabitsMerge.js', 'src/cloud/sync/trackedHabitsMerge.test.js'],
    ['src/cloud/sync/settingMerge.js', 'src/cloud/sync/settingMerge.test.js'],
    ['src/lib/todos/reminderParts.js', 'src/lib/todos/reminderParts.test.js'],
    // The models: their part times, and the checks every load and pull runs on stored or downloaded data.
    ['src/data/model/entry.js', 'src/data/model/entry.test.js'],
    ['src/data/model/goal.js', 'src/data/model/goal.test.js'],
    ['src/data/sync/firstSignInMerge.js', 'src/data/sync/firstSignInMerge.test.js'],
    ['src/cloud/sync/cloudPush.js', 'src/cloud/sync/cloudPush.test.js'],
    // Row 86: the clock every change's time comes from, and the times a pull takes in.
    ['src/data/sync/changeClock.js', 'src/data/sync/changeClock.test.js'],
    ['src/cloud/sync/pulledChangeTimes.js', 'src/cloud/sync/pulledChangeTimes.test.js'],
];

const OPERATORS = [
    [/>=/g, '>'], [/(?<![=!<>])>(?![=>])/g, '>='], [/<=/g, '<'], [/(?<![=<])<(?![=])/g, '<='],
    [/===/g, '!=='], [/!==/g, '==='], [/&&/g, '||'], [/\|\|/g, '&&'],
    [/Math\.max/g, 'Math.min'], [/Math\.min/g, 'Math.max'], [/\btrue\b/g, 'false'], [/\bfalse\b/g, 'true'],
    [/!(?=[\w(])/g, ''], [/ \+ 1\b/g, ' - 1'], [/ - 1\b/g, ' + 1'],
];

/** Mutants no input can tell apart from the code, by file, the line as written, and the flip. */
const EQUIVALENT = [
    { file: 'src/cloud/sync/moodMerge.js', line: 'const dayFromCloud = queued || there.deleted ? there.at > here.at : there.at >= here.at;', flip: '>= -> >',
      why: 'With nothing queued and a live cloud row, the phone holds the day too, so both sides are live and the tie decides nothing.' },
    { file: 'src/cloud/sync/reminderMerge.js', line: ': pendingAt > -Infinity ? { deleted: true, at: pendingAt, item: op?.deleted ? op.item : null } : null;', flip: '> -> >=',
      why: 'A tombstone at -Infinity with no item loses to any cloud row, which is what a missing local copy does.' },
    { file: 'src/cloud/sync/reminderMerge.js', line: 'const opAt = op.deleted || !op.item ? op.at : reminderLiveAt(op.item);', flip: '! -> ',
      why: "A change op always carries its item. Timing it by the op instead of the item's live time only sends an upload the database skips." },
    { file: 'src/cloud/sync/goalMerge.js', line: 'const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);', flip: '> -> >=',
      why: 'A goal has one progress row per day, so two history entries never share a date.' },
    { file: 'src/cloud/sync/goalMerge.js', line: 'const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);', flip: '< -> <=',
      why: 'A goal has one progress row per day, so two history entries never share a date.' },
    { file: 'src/cloud/sync/goalMerge.js', line: 'updatedAt: Math.max(Number(base.updatedAt) || 0, Number(row.updated_at_ms) || 0),', flip: '|| -> &&', occurrence: 0,
      why: "The database keeps a goal row's time at the larger of the two sides' (migration 20261210050000), never below its payload's." },
    { file: 'src/data/model/entry.js', line: 'if (Number.isFinite(at) && at > 0 && at <= entry.updatedAt)', flip: '<= -> <',
      why: "At the entry's own time the fallback is that same time." },
    { file: 'src/data/model/entry.js', line: "if (!raw || typeof raw !== 'object' || Array.isArray(raw))", flip: '|| -> &&', occurrence: 1,
      why: 'An array has no day keys, which every kept entry needs.' },
    { file: 'src/data/model/goal.js', line: 'if (Number.isFinite(at) && at > 0 && at <= goal.updatedAt)', flip: '<= -> <',
      why: "At the goal's own time the fallback is that same time." },
    { file: 'src/data/model/goal.js', line: 'return Number.isFinite(at) && at > 0 && at <= fields ? at : fields;', flip: '<= -> <',
      why: "At the fields' time the fallback is that same time." },
    { file: 'src/data/model/goal.js', line: "const id = typeof o.id === 'string' && o.id.length > 0 ? o.id : null;", flip: '> -> >=',
      why: 'An empty id is rejected on the next line.' },
    { file: 'src/data/model/goal.js', line: 'targetValue: targetValue > 0 ? targetValue : 1,', flip: '> -> >=',
      why: 'canonicalizeGoalModel reads a target of 0 as 1 too.' },
    { file: 'src/data/sync/firstSignInMerge.js', line: 'const history = [...days.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));', flip: '> -> >=',
      why: 'The merged history has one entry per date, so the sort never compares two equal dates.' },
    { file: 'src/data/sync/firstSignInMerge.js', line: 'const history = [...days.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));', flip: '< -> <=',
      why: 'The merged history has one entry per date, so the sort never compares two equal dates.' },
    { file: 'src/cloud/sync/cloudPush.js', line: 'for (let i = 0; i < ops.length; i += ROWS_PER_REQUEST) {', flip: '< -> <=',
      why: 'The extra pass gets an empty slice, which builds no rows and sends no request.' },
    { file: 'src/cloud/sync/trackedHabitsMerge.js', line: "const raw = row?.habit_times && typeof row.habit_times === 'object' && !Array.isArray(row.habit_times) ? row.habit_times : {};", flip: '&& -> ||', occurrence: 0,
      why: 'Only catalog habit ids are read from it, and an array or a string has none.' },
];

function mutantsOf(source) {
    const out = [];
    source.split('\n').forEach((line, index) => {
        const code = line.trim();
        if (/^(\/\/|\*|\/\*|import |export \{)/.test(code))
            return;
        for (const [pattern, to] of OPERATORS) {
            [...line.matchAll(pattern)].forEach((match, occurrence) => {
                const before = line.slice(0, match.index);
                if ((before.match(/'/g)?.length ?? 0) % 2 === 1 || (before.match(/`/g)?.length ?? 0) % 2 === 1)
                    return;
                if (to === '>=' && line.slice(match.index - 1, match.index + 1) === '=>')
                    return;
                out.push({ index, code, occurrence, flip: `${match[0]} -> ${to}`, text: line.slice(0, match.index) + to + line.slice(match.index + match[0].length) });
            });
        }
    });
    return out;
}

const listed = (file, mutant) => EQUIVALENT.find((e) => e.file === file && e.line === mutant.code && e.flip === mutant.flip && (e.occurrence ?? mutant.occurrence) === mutant.occurrence);

const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'kairo-mutants-'));
const cleanUp = () => fs.rmSync(copy, { recursive: true, force: true });
process.on('SIGINT', () => {
    cleanUp();
    process.exit(130);
});
try {
    const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' }).split('\0').filter((f) => f && fs.existsSync(path.join(root, f)));
    for (const file of files) {
        fs.mkdirSync(path.dirname(path.join(copy, file)), { recursive: true });
        fs.copyFileSync(path.join(root, file), path.join(copy, file));
    }
    fs.symlinkSync(path.join(root, 'node_modules'), path.join(copy, 'node_modules'));
    let unexplained = 0;
    const seen = new Set();
    for (const [file, test] of MODULES) {
        const target = path.join(copy, file);
        const original = fs.readFileSync(target, 'utf8');
        const lines = original.split('\n');
        const mutants = mutantsOf(original);
        let killed = 0;
        for (const mutant of mutants) {
            const next = [...lines];
            next[mutant.index] = mutant.text;
            fs.writeFileSync(target, next.join('\n'));
            const run = spawnSync(path.join(copy, 'node_modules/.bin/jest'), ['--runTestsByPath', test, '--bail', '--silent'], {
                cwd: copy, encoding: 'utf8', env: { ...process.env, NODE_ENV: 'test', TZ: 'America/Los_Angeles' },
            });
            fs.writeFileSync(target, original);
            if (run.status !== 0) {
                killed += 1;
                continue;
            }
            const equivalent = listed(file, mutant);
            if (equivalent) {
                seen.add(equivalent);
                continue;
            }
            unexplained += 1;
            console.log(`SURVIVED ${file}:${mutant.index + 1} (${mutant.flip})  ${mutant.code}`);
        }
        console.log(`${file}: ${killed} of ${mutants.length} killed`);
    }
    const stale = EQUIVALENT.filter((e) => !seen.has(e));
    for (const e of stale)
        console.log(`STALE ${e.file} (${e.flip})  ${e.line}: no surviving mutant matches it any more`);
    console.log(`\n${unexplained} unexplained survivors, ${seen.size} equivalent, ${stale.length} stale entries.`);
    process.exitCode = unexplained > 0 || stale.length > 0 ? 1 : 0;
}
finally {
    cleanUp();
}
