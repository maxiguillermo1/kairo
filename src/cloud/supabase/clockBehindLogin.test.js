/**
 * Audit row 87: why a sync gets a new access token when the database turns the old one away. The
 * server sends each token's expiry as its own clock's time (`expires_at`, supabase/auth
 * internal/tokens/service.go), and the auth client compares it with the phone's clock. A phone whose
 * clock runs behind keeps sending a token the server has expired, for as long as its clock is behind.
 * This drives the real supabase-js client against a fake server that keeps the real time.
 */
import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL = 'https://kairo-test.supabase.co';
const HOUR = 3600;
const START = Math.floor(new Date(2026, 2, 4, 9, 0, 0).getTime() / 1000);
/** The server's clock, in seconds. */
let serverNow = START;
let issued = 0;

const base64url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const claimsOf = (token) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));

/** A session as Supabase Auth sends it: the token expires an hour from the server's now. */
function newSession() {
    issued += 1;
    const exp = serverNow + HOUR;
    const user = { id: 'user-1', aud: 'authenticated', role: 'authenticated', email: 'maxi@example.com' };
    return {
        access_token: `${base64url({ alg: 'HS256', typ: 'JWT' })}.${base64url({ sub: user.id, aud: 'authenticated', role: 'authenticated', iat: serverNow, exp, session_id: 'session-1' })}.signature`,
        token_type: 'bearer',
        expires_in: HOUR,
        expires_at: exp,
        refresh_token: `refresh-${issued}`,
        user,
    };
}

function reply(status, body) {
    return {
        ok: status >= 200 && status < 300,
        status,
        statusText: String(status),
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => body,
        text: async () => JSON.stringify(body),
    };
}

/** Supabase Auth's token endpoint, and the database turning away a token past its expiry, as PostgREST does. */
async function fakeServer(input, init) {
    const url = String(typeof input === 'string' ? input : input.url);
    if (url.includes('/auth/v1/token'))
        return reply(200, newSession());
    if (url.includes('/rest/v1/')) {
        const token = new Headers(init?.headers).get('Authorization')?.replace('Bearer ', '') ?? '';
        if (claimsOf(token).exp <= serverNow)
            return reply(401, { code: 'PGRST303', details: null, hint: null, message: 'JWT expired' });
        return reply(200, []);
    }
    return reply(404, {});
}

function phone() {
    const kept = new Map();
    const storage = {
        getItem: async (key) => kept.get(key) ?? null,
        setItem: async (key, value) => void kept.set(key, value),
        removeItem: async (key) => void kept.delete(key),
    };
    return createClient(SUPABASE_URL, 'anon-key', {
        auth: { storage, autoRefreshToken: false, persistSession: true, detectSessionInUrl: false },
        global: { fetch: fakeServer },
    });
}

/** Time passes on the server and on the phone, whose clock reads `behind` seconds earlier. */
function passTime(seconds, behind) {
    serverNow += seconds;
    jest.setSystemTime((serverNow - behind) * 1000);
}

beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
    serverNow = START;
    issued = 0;
});

afterEach(() => {
    jest.useRealTimers();
});

describe('a phone whose clock runs behind', () => {
    it('keeps sending an access token the server has expired, until its own clock reaches the expiry', async () => {
        passTime(0, HOUR);
        const client = phone();
        await client.auth.signInWithPassword({ email: 'maxi@example.com', password: 'test-password' });
        expect((await client.from('mood_entries').select('date')).error).toBeNull();
        // An hour and a minute later the server has expired the token, and the phone's clock says it has an hour left.
        passTime(HOUR + 60, HOUR);
        expect((await client.from('mood_entries').select('date')).error).toMatchObject({ code: 'PGRST303', message: 'JWT expired' });
        expect((await client.from('mood_entries').select('date')).error).toMatchObject({ code: 'PGRST303' });
        expect(issued).toBe(1);
        // A refresh gets a token the server accepts, whatever the phone's clock says.
        const { data, error } = await client.auth.refreshSession();
        expect(error).toBeNull();
        expect(data.session.refresh_token).toBe('refresh-2');
        expect((await client.from('mood_entries').select('date')).error).toBeNull();
    });

    it('gets a new token by itself on a clock that reads right', async () => {
        passTime(0, 0);
        const client = phone();
        await client.auth.signInWithPassword({ email: 'maxi@example.com', password: 'test-password' });
        passTime(HOUR + 60, 0);
        expect((await client.from('mood_entries').select('date')).error).toBeNull();
        expect(issued).toBe(2);
    });
});
