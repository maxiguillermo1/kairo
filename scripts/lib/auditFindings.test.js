/**
 * @fileoverview The release audit fails on any unreviewed advisory, on a stale review, and on an
 * exception nothing needs.
 */
const { advisoriesOf, auditFindings } = require('./auditFindings');

// The shape `npm audit --omit=dev --json` gave on 2026-12-07, after audit fix and the postcss pin's removal.
const report = {
    vulnerabilities: {
        '@expo/fingerprint': { severity: 'moderate', via: ['minimatch'] },
        expo: { severity: 'moderate', via: ['@expo/fingerprint'] },
        minimatch: {
            severity: 'moderate',
            via: [
                { source: 1244623, name: 'minimatch', title: 'minimatch has potential denial of service via globparts amplification', url: 'https://github.com/advisories/GHSA-g3hv-75wg-m249', severity: 'moderate', range: '>=7.0.0 <11.0.1' },
                { source: 1251034, name: 'minimatch', title: 'minimatch: minimatch.escape() output matches more or less than the literal input', url: 'https://github.com/advisories/GHSA-c859-jr93-m5j4', severity: 'moderate', range: '>=7.4.0 <=11.0.7' },
            ],
        },
    },
};
const exception = (id) => ({ id, package: 'minimatch', reason: 'reviewed', until: '2027-03-01' });
const reviewed = [exception('GHSA-g3hv-75wg-m249'), exception('GHSA-c859-jr93-m5j4')];

describe('auditFindings', () => {
    it('reads each advisory once, from the package it names', () => {
        expect(advisoriesOf(report).map((advisory) => `${advisory.package} ${advisory.id}`)).toEqual([
            'minimatch GHSA-g3hv-75wg-m249',
            'minimatch GHSA-c859-jr93-m5j4',
        ]);
    });

    it('passes when every advisory has a current review', () => {
        expect(auditFindings(report, reviewed, '2026-12-07')).toEqual({ blocking: [], expired: [], unused: [] });
    });

    it('fails on an advisory nobody reviewed', () => {
        const withNew = JSON.parse(JSON.stringify(report));
        withNew.vulnerabilities.postcss = {
            severity: 'high',
            via: [{ source: 1, name: 'postcss', title: 'sourceMappingURL reads arbitrary .map files', url: 'https://github.com/advisories/GHSA-fxqj-rqcc-2cmp', severity: 'high', range: '<=8.5.22' }],
        };
        expect(auditFindings(withNew, reviewed, '2026-12-07').blocking.map((advisory) => advisory.id)).toEqual(['GHSA-fxqj-rqcc-2cmp']);
    });

    it('fails once a review date passes', () => {
        const findings = auditFindings(report, reviewed, '2027-03-02');
        expect(findings.expired).toHaveLength(2);
        expect(findings.blocking).toHaveLength(2);
    });

    it('fails on an exception the audit no longer needs', () => {
        const fixed = { vulnerabilities: {} };
        expect(auditFindings(fixed, reviewed, '2026-12-07').unused.map((stale) => stale.id)).toEqual(['GHSA-g3hv-75wg-m249', 'GHSA-c859-jr93-m5j4']);
    });

    it('matches an exception to its package too, not only its advisory id', () => {
        const elsewhere = [{ ...exception('GHSA-g3hv-75wg-m249'), package: 'glob' }, exception('GHSA-c859-jr93-m5j4')];
        expect(auditFindings(report, elsewhere, '2026-12-07').blocking.map((advisory) => advisory.id)).toEqual(['GHSA-g3hv-75wg-m249']);
    });

    it('ignores advisories below moderate', () => {
        const low = { vulnerabilities: { tar: { severity: 'low', via: [{ source: 2, url: 'https://github.com/advisories/GHSA-low', severity: 'low', title: 't', range: '*' }] } } };
        expect(auditFindings(low, [], '2026-12-07').blocking).toEqual([]);
    });
});
