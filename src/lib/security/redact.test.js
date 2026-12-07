/**
 * @fileoverview What redaction keeps from logged metadata (CLAUDE.md: never log note text).
 */
import { redact } from './redact';

describe('redact', () => {
    // Audit row 57. supabase-js returns a refused request's error as PostgREST's body, and Postgres puts
    // the refused row in `details`, note text included.
    it.failing('a database error keeps its code and message, and never the row it describes', () => {
        const error = {
            code: '23502',
            details: 'Failing row contains (00000000-0000-4000-8000-00000000a11a, 2026-05-01, B, I cried at work today, 1, 5, null).',
            hint: null,
            message: 'null value in column "note_at_ms" of relation "mood_entries" violates not-null constraint',
        };
        const logged = JSON.stringify(redact({ table: 'mood_entries', error }));
        expect(logged).not.toContain('I cried at work today');
        expect(redact({ error })).toMatchObject({ error: { code: '23502', message: error.message } });
    });

    it('drops note text under any key that names a note', () => {
        expect(redact({ note: 'private words', noteLength: 13 })).toEqual({ note: '[REDACTED]', noteLength: '[REDACTED]' });
    });
});
