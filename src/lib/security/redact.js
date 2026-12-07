/**
 * @fileoverview Redaction helpers to prevent sensitive data leakage in logs.
 * @module lib/security/redact
 *
 * Kairo is a local-first app, but logs can still leak via:
 * - device logs
 * - crash reports / screenshots
 * - shared debug output
 *
 * This module provides conservative redaction for common sensitive fields.
 */
const SENSITIVE_KEYS = new Set([
    'note',
    'notes',
    'entry',
    'entries',
    'mood',
    'kairo.entries',
    'kairo.settings',
    'payload',
    'data',
    'value',
    'token',
    'access_token',
    'refresh_token',
    'session',
    'authorization',
    'password',
    'email',
    // A database error from supabase-js: Postgres puts the refused row, note text included, in
    // `details` ("Failing row contains (...)"). Its code and message stay.
    'details',
]);
const IS_DEV = typeof __DEV__ !== 'undefined' && __DEV__;
function isPlainObject(v) {
    return !!v && typeof v === 'object' && v.constructor === Object;
}
function clampString(s, maxLen) {
    // If it's "big", treat as sensitive by default (notes / serialized blobs).
    if (s.length > maxLen)
        return `[REDACTED_STRING len=${s.length}]`;
    const t = s.trimStart();
    // Serialized payload hints (avoid leaking blobs in logs).
    if ((t.startsWith('{') || t.startsWith('[')) && s.length > 60) {
        return `[REDACTED_STRING len=${s.length}]`;
    }
    if (s.includes('"note"') || s.includes('"entries"') || s.includes('"mood"')) {
        return `[REDACTED_STRING len=${s.length}]`;
    }
    if (!IS_DEV && (s.startsWith('kairo.') || /^\d{4}-\d{2}-\d{2}$/.test(s))) {
        return '[REDACTED]';
    }
    return s;
}
function redactKey(k) {
    const key = k.toLowerCase();
    if (SENSITIVE_KEYS.has(key) || key.includes('note') || key.includes('entry') || key.includes('token') || key.includes('password') || key.includes('secret'))
        return true;
    if (!IS_DEV && (key === 'key' || key === 'id' || key === 'date' || key === 'datekey' || key === 'daykey'))
        return true;
    return false;
}
function safeErrorShape(e) {
    // Never attach arbitrary properties; keep it minimal.
    if (!IS_DEV) {
        return { name: e.name };
    }
    return {
        name: e.name,
        message: e.message,
        // Stack traces can include file paths but not user content; still keep them dev-only at call sites.
        stack: e.stack,
    };
}
export function redact(value, opts = {}) {
    const maxDepth = opts.maxDepth ?? 4;
    const maxStringLength = opts.maxStringLength ?? 240;
    const seen = new WeakSet();
    function walk(v, depth) {
        if (v == null)
            return v;
        if (typeof v === 'string')
            return clampString(v, maxStringLength);
        if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint')
            return v;
        if (v instanceof Error)
            return safeErrorShape(v);
        if (depth >= maxDepth)
            return '[REDACTED]';
        if (Array.isArray(v)) {
            return v.map((x) => walk(x, depth + 1));
        }
        if (typeof v === 'object') {
            const obj = v;
            if (seen.has(obj))
                return '[REDACTED]';
            seen.add(obj);
            // Preserve non-plain objects as an opaque label.
            if (!isPlainObject(v))
                return '[REDACTED]';
            const out = {};
            for (const [k, val] of Object.entries(v)) {
                if (redactKey(k)) {
                    out[k] = '[REDACTED]';
                }
                else {
                    out[k] = walk(val, depth + 1);
                }
            }
            return out;
        }
        return '[REDACTED]';
    }
    return walk(value, 0);
}
