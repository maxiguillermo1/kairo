/**
 * @fileoverview PostgREST's answers to an access token it won't take (audit row 87): PGRST303, the
 * token's claims failed, as for an expired token, and PGRST301, the token couldn't be decoded or isn't
 * valid. The auth client judges a token's expiry by the phone's clock against the server's expiry time,
 * so a phone whose clock runs behind keeps sending one the server has expired. A new token from the
 * refresh token gets past it.
 * @module cloud/supabase/loginRejected
 */
const REJECTED = new Set(['PGRST301', 'PGRST303']);

/** True when `error`, from a database call, turned the access token away. */
export function isLoginRejected(error) {
    return REJECTED.has(error?.code);
}
