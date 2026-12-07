/**
 * @fileoverview Compares two Apple privacy manifests as data: the one app.config.js declares and the
 * one a build ships. Order doesn't matter. Every reason, category, collected data type and tracking
 * value does.
 */

/** @param {object} manifest a parsed PrivacyInfo.xcprivacy */
function canonical(manifest) {
    const reasons = new Map();
    for (const type of manifest.NSPrivacyAccessedAPITypes ?? []) {
        const category = type.NSPrivacyAccessedAPIType;
        reasons.set(category, new Set([...(reasons.get(category) ?? []), ...(type.NSPrivacyAccessedAPITypeReasons ?? [])]));
    }
    const collected = new Map();
    for (const type of manifest.NSPrivacyCollectedDataTypes ?? []) {
        collected.set(type.NSPrivacyCollectedDataType, JSON.stringify({
            linked: type.NSPrivacyCollectedDataTypeLinked === true,
            tracking: type.NSPrivacyCollectedDataTypeTracking === true,
            purposes: [...(type.NSPrivacyCollectedDataTypePurposes ?? [])].sort(),
        }));
    }
    return {
        reasons,
        collected,
        tracking: manifest.NSPrivacyTracking === true,
        domains: [...(manifest.NSPrivacyTrackingDomains ?? [])].sort().join(' '),
    };
}

/**
 * Every way the built manifest differs from the declared one, one sentence each. Empty when they match.
 * @param {object} declared
 * @param {object} built
 * @returns {string[]}
 */
function manifestDifferences(declared, built) {
    const want = canonical(declared);
    const got = canonical(built);
    const differences = [];
    for (const category of new Set([...want.reasons.keys(), ...got.reasons.keys()])) {
        if (!want.reasons.has(category))
            differences.push(`${category}: only the build declares this category`);
        if (!got.reasons.has(category))
            differences.push(`${category}: the build leaves this category out`);
        const wanted = want.reasons.get(category) ?? new Set();
        const shipped = got.reasons.get(category) ?? new Set();
        for (const reason of shipped) {
            if (!wanted.has(reason))
                differences.push(`${category}: the build adds ${reason}`);
        }
        for (const reason of wanted) {
            if (!shipped.has(reason))
                differences.push(`${category}: the build drops ${reason}`);
        }
    }
    for (const type of new Set([...want.collected.keys(), ...got.collected.keys()])) {
        if (want.collected.get(type) !== got.collected.get(type))
            differences.push(`${type}: the build declares ${got.collected.get(type) ?? 'nothing'}, app.config.js ${want.collected.get(type) ?? 'nothing'}`);
    }
    if (want.tracking !== got.tracking)
        differences.push(`NSPrivacyTracking: the build says ${got.tracking}, app.config.js ${want.tracking}`);
    if (want.domains !== got.domains)
        differences.push(`NSPrivacyTrackingDomains: the build lists "${got.domains}", app.config.js "${want.domains}"`);
    return differences;
}

module.exports = { manifestDifferences };
