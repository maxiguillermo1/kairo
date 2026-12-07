/**
 * @fileoverview What Supabase's advisors report that no reviewed exception covers.
 *
 * The advisors are splinter's lints (scripts/vendor/splinter), the same queries behind the Security
 * and Performance Advisors in Supabase's dashboard. Each finding names a lint and, in its metadata,
 * the object it is about.
 */

const LEVEL = { INFO: 0, WARN: 1, ERROR: 2 };
const SETTINGS_END = 'end $$;';

/**
 * splinter.sql as one script whose last statement returns every finding as a JSON array. The file
 * opens with settings for its own transaction, then one query that unions every lint.
 * @param {string} splinterSql
 * @returns {string}
 */
function lintScript(splinterSql) {
    const at = splinterSql.indexOf(SETTINGS_END);
    if (at < 0)
        throw new Error(`splinter.sql no longer ends its settings with "${SETTINGS_END}"`);
    const settings = splinterSql.slice(0, at + SETTINGS_END.length);
    const query = splinterSql.slice(at + SETTINGS_END.length).trim().replace(/;\s*$/, '');
    return `${settings}\nselect coalesce(pg_catalog.json_agg(lint), '[]') from (\n${query}\n) lint;`;
}

/** The object a finding is about, as `schema.name`. */
const objectOf = (finding) => `${finding.metadata?.schema ?? ''}.${finding.metadata?.name ?? ''}`;

/** A finding as `lint schema.name`, the form plants and messages use. */
const keyOf = (finding) => `${finding.name} ${objectOf(finding)}`;

/**
 * @param {object[]} findings splinter's rows: name, level, detail, metadata and the rest
 * @param {{ lint: string, objects: string[], reason: string, until: string }[]} exceptions reviewed findings, each until a review date
 * @param {string} today local `YYYY-MM-DD`
 * @param {string} [minLevel] the lowest level that counts
 * @returns {{ blocking: object[], expired: object[], unused: { lint: string, object: string }[] }} findings nobody reviewed,
 *   exceptions past their review date, and objects an exception lists that the advisors no longer report
 */
function advisorFindings(findings, exceptions, today, minLevel = 'WARN') {
    const counted = findings.filter((finding) => (LEVEL[finding.level] ?? LEVEL.ERROR) >= LEVEL[minLevel]);
    const current = exceptions.filter((exception) => exception.until >= today);
    const covered = (finding) => current.some((exception) => exception.lint === finding.name && exception.objects.includes(objectOf(finding)));
    const reported = new Set(counted.map(keyOf));
    return {
        blocking: counted.filter((finding) => !covered(finding)),
        expired: exceptions.filter((exception) => exception.until < today),
        unused: exceptions.flatMap((exception) => exception.objects
            .filter((object) => !reported.has(`${exception.lint} ${object}`))
            .map((object) => ({ lint: exception.lint, object }))),
    };
}

/**
 * The findings each plant should have caused and didn't.
 * @param {object[]} findings splinter's rows from a run with the plants in place
 * @param {{ expect: string[] }[]} plants
 * @returns {string[]} `lint schema.name` for each one missing
 */
function missedPlants(findings, plants) {
    const reported = new Set(findings.map(keyOf));
    return plants.flatMap((plant) => plant.expect.filter((expected) => !reported.has(expected)));
}

module.exports = { advisorFindings, keyOf, lintScript, missedPlants, objectOf };
