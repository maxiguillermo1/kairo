/**
 * @fileoverview Secure session storage adapter for Supabase Auth.
 * @module cloud/supabase/sessionStorage
 */
import * as SecureStore from 'expo-secure-store';
import { getSupabaseAuthStorageKey } from '../config';
import { logger } from '../../lib/security/logger';

const LEGACY_STORAGE_KEY = 'kairo.supabase.auth.session';

function resolveStorageKey(key) {
    if (key === 'supabase.auth.token' || key === LEGACY_STORAGE_KEY) {
        return getSupabaseAuthStorageKey();
    }
    return key;
}

export const supabaseSecureStorage = {
    async getItem(key) {
        try {
            return await SecureStore.getItemAsync(resolveStorageKey(key));
        }
        catch (e) {
            logger.warn('auth.secureStore.read_failed', { op: 'getItem', error: e });
            return null;
        }
    },
    async setItem(key, value) {
        try {
            await SecureStore.setItemAsync(resolveStorageKey(key), value);
        }
        catch (e) {
            logger.warn('auth.secureStore.write_failed', { op: 'setItem', error: e });
        }
    },
    async removeItem(key) {
        const resolved = resolveStorageKey(key);
        try {
            await SecureStore.deleteItemAsync(resolved);
        }
        catch (e) {
            logger.warn('auth.secureStore.write_failed', { op: 'removeItem', error: e });
            throw e;
        }
    },
};

export async function clearSupabaseSessionStorage() {
    const keys = new Set([getSupabaseAuthStorageKey(), LEGACY_STORAGE_KEY, 'supabase.auth.token']);
    for (const key of keys) {
        try {
            await SecureStore.deleteItemAsync(key);
        }
        catch (e) {
            logger.warn('auth.secureStore.write_failed', { op: 'clearSession', key, error: e });
        }
    }
}

/**
 * True when supabase-js has a login saved on this device. Reads SecureStore only (no network),
 * so it stays true offline even when the access token has expired and cannot refresh yet.
 * Sign-out removes the item, and a user who never signed in has none.
 */
export async function hasPersistedAuthSession() {
    try {
        const raw = await SecureStore.getItemAsync(getSupabaseAuthStorageKey());
        return typeof raw === 'string' && raw.length > 0;
    }
    catch {
        return false;
    }
}

/**
 * The user id in supabase-js's saved login, or null. Reads SecureStore only (no network). Used once
 * to derive the sync link for a user who signed in before the link existed.
 */
export async function readPersistedAuthUserId() {
    try {
        const raw = await SecureStore.getItemAsync(getSupabaseAuthStorageKey());
        const id = raw ? JSON.parse(raw)?.user?.id : null;
        return typeof id === 'string' && id.length > 0 ? id : null;
    }
    catch {
        return null;
    }
}
