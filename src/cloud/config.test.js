/**
 * @fileoverview The OAuth redirect Google sign-in passes to Supabase uses the app's URL scheme.
 * Commit 607815c removed the scheme's constant and kept its use, so the redirect threw a
 * ReferenceError, and every test mocked it (audit row 68).
 */
import { getAuthRedirectUri } from './config';

describe('getAuthRedirectUri', () => {
    it("is the app scheme's auth callback, as app.config.js declares the scheme", () => {
        const { scheme } = require('../../app.config.js').default;
        expect(scheme).toBe('kairo');
        expect(getAuthRedirectUri()).toBe(`${scheme}://auth/callback`);
    });
});
