/**
 * @fileoverview Which advisories in an `npm audit --json` report no reviewed exception covers.
 */

const SEVERITY = { info: 0, low: 1, moderate: 2, high: 3, critical: 4 };

/**
 * Every advisory the report names, once per package it affects. A `via` that is a plain string
 * only says the package depends on another vulnerable one, which lists the advisory itself.
 * @param {object} report
 * @returns {{ id: string, package: string, severity: string, title: string, range: string }[]}
 */
function advisoriesOf(report) {
    const out = [];
    for (const [name, vulnerability] of Object.entries(report.vulnerabilities ?? {})) {
        for (const via of vulnerability.via ?? []) {
            if (typeof via === 'string')
                continue;
            const id = String(via.url ?? '').split('/').pop() || String(via.source);
            out.push({ id, package: name, severity: via.severity, title: via.title, range: via.range });
        }
    }
    return out;
}

/**
 * @param {object} report `npm audit --json`
 * @param {{ id: string, package: string, reason: string, until: string }[]} exceptions reviewed advisories, each until a review date
 * @param {string} today local `YYYY-MM-DD`
 * @param {string} [minSeverity]
 * @returns {{ blocking: object[], expired: object[], unused: object[] }} advisories nobody reviewed, exceptions past their
 *   review date, and exceptions for advisories the report no longer names
 */
function auditFindings(report, exceptions, today, minSeverity = 'moderate') {
    const advisories = advisoriesOf(report).filter((advisory) => (SEVERITY[advisory.severity] ?? SEVERITY.critical) >= SEVERITY[minSeverity]);
    const current = exceptions.filter((exception) => exception.until >= today);
    const matches = (advisory, exception) => advisory.id === exception.id && advisory.package === exception.package;
    return {
        blocking: advisories.filter((advisory) => !current.some((exception) => matches(advisory, exception))),
        expired: exceptions.filter((exception) => exception.until < today),
        unused: current.filter((exception) => !advisories.some((advisory) => matches(advisory, exception))),
    };
}

module.exports = { advisoriesOf, auditFindings };
