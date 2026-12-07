/**
 * @fileoverview The advisors gate fails on any unreviewed finding at WARN or worse, on a stale
 * review, on an exception nothing needs, and on a plant the lints didn't catch.
 */
const { advisorFindings, keyOf, lintScript, missedPlants } = require('./advisorFindings');

// Rows as splinter (cc529aa) returned them on 2026-12-07 for a fresh database with every migration.
const finding = (name, level, schema, objectName) => ({ name, level, categories: ['SECURITY'], detail: `${name} on ${objectName}`, metadata: { schema, name: objectName }, cache_key: `${name}_${objectName}` });
const initplan = (table) => finding('auth_rls_initplan', 'WARN', 'public', table);
const findings = [
    initplan('profiles'),
    initplan('profiles'),
    initplan('mood_entries'),
    finding('unused_index', 'INFO', 'public', 'mood_entries'),
    finding('function_search_path_mutable', 'WARN', 'public', 'touch_changed_xid'),
    finding('authenticated_security_definer_function_executable', 'WARN', 'public', 'delete_own_account'),
];
const reviewed = [
    { lint: 'auth_rls_initplan', objects: ['public.profiles', 'public.mood_entries'], reason: 'measured', until: '2027-06-01' },
    { lint: 'authenticated_security_definer_function_executable', objects: ['public.delete_own_account'], reason: 'by design', until: '2027-06-01' },
];

describe('advisorFindings', () => {
    it('blocks a finding at WARN that no exception covers, and leaves INFO alone', () => {
        const { blocking, expired, unused } = advisorFindings(findings, reviewed, '2026-12-07');
        expect(blocking.map(keyOf)).toEqual(['function_search_path_mutable public.touch_changed_xid']);
        expect(expired).toEqual([]);
        expect(unused).toEqual([]);
    });

    it('blocks an ERROR, and a level it has never seen, even with nothing else wrong', () => {
        const errors = [finding('rls_disabled_in_public', 'ERROR', 'public', 'new_table'), finding('a_new_lint', 'SEVERE', 'public', 'x')];
        expect(advisorFindings(errors, [], '2026-12-07').blocking.map(keyOf)).toEqual(['rls_disabled_in_public public.new_table', 'a_new_lint public.x']);
    });

    it('covers only the objects an exception lists, so a new table needs its own review', () => {
        const { blocking } = advisorFindings([initplan('new_table')], reviewed, '2026-12-07');
        expect(blocking.map(keyOf)).toEqual(['auth_rls_initplan public.new_table']);
    });

    it('covers only the lint an exception names', () => {
        const other = [finding('anon_security_definer_function_executable', 'WARN', 'public', 'delete_own_account')];
        expect(advisorFindings(other, reviewed, '2026-12-07').blocking.map(keyOf)).toEqual(['anon_security_definer_function_executable public.delete_own_account']);
    });

    it('stops covering a finding on the day after its review date, and reports the exception', () => {
        const { blocking, expired } = advisorFindings([initplan('profiles')], [reviewed[0]], '2027-06-02');
        expect(blocking.map(keyOf)).toEqual(['auth_rls_initplan public.profiles']);
        expect(expired).toEqual([reviewed[0]]);
        expect(advisorFindings([initplan('profiles'), initplan('mood_entries')], [reviewed[0]], '2027-06-01').blocking).toEqual([]);
    });

    it('reports each object an exception lists that the advisors no longer find', () => {
        const { unused } = advisorFindings([initplan('profiles')], reviewed, '2026-12-07');
        expect(unused).toEqual([
            { lint: 'auth_rls_initplan', object: 'public.mood_entries' },
            { lint: 'authenticated_security_definer_function_executable', object: 'public.delete_own_account' },
        ]);
    });

    it('does not count an INFO finding as the use of an exception', () => {
        const infoOnly = [finding('unused_index', 'INFO', 'public', 'mood_entries')];
        const exceptions = [{ lint: 'unused_index', objects: ['public.mood_entries'], reason: 'r', until: '2027-06-01' }];
        expect(advisorFindings(infoOnly, exceptions, '2026-12-07').unused).toEqual([{ lint: 'unused_index', object: 'public.mood_entries' }]);
    });
});

describe('missedPlants', () => {
    const plants = [
        { expect: ['function_search_path_mutable public.probe_plant_search_path'] },
        { expect: ['anon_security_definer_function_executable public.probe_plant_definer', 'authenticated_security_definer_function_executable public.probe_plant_definer'] },
    ];

    it('passes when every planted finding is reported', () => {
        const caught = [
            finding('function_search_path_mutable', 'WARN', 'public', 'probe_plant_search_path'),
            finding('anon_security_definer_function_executable', 'WARN', 'public', 'probe_plant_definer'),
            finding('authenticated_security_definer_function_executable', 'WARN', 'public', 'probe_plant_definer'),
        ];
        expect(missedPlants(caught, plants)).toEqual([]);
    });

    it('names each planted finding that is missing, including one of a pair', () => {
        const partly = [finding('anon_security_definer_function_executable', 'WARN', 'public', 'probe_plant_definer')];
        expect(missedPlants(partly, plants)).toEqual([
            'function_search_path_mutable public.probe_plant_search_path',
            'authenticated_security_definer_function_executable public.probe_plant_definer',
        ]);
    });

    it('misses everything when the lints return nothing', () => {
        expect(missedPlants([], plants)).toHaveLength(3);
    });
});

describe('lintScript', () => {
    const splinter = "set local search_path = '';\n\ndo $$\nbegin\n  perform 1;\nend $$;\n\n(\nselect 'a' as name)\nunion all\n(\nselect 'b' as name)";

    it('keeps the settings and wraps the lint query so it returns one JSON array', () => {
        expect(lintScript(splinter)).toBe("set local search_path = '';\n\ndo $$\nbegin\n  perform 1;\nend $$;\nselect coalesce(pg_catalog.json_agg(lint), '[]') from (\n(\nselect 'a' as name)\nunion all\n(\nselect 'b' as name)\n) lint;");
    });

    it('drops a trailing semicolon from the query', () => {
        expect(lintScript(`${splinter};\n`)).toMatch(/select 'b' as name\)\n\) lint;$/);
    });

    it('refuses a file whose shape changed', () => {
        expect(() => lintScript('select 1')).toThrow('settings');
    });
});
