/**
 * @fileoverview Reloads what a screen shows when a sync pull lands. A screen loads when it gains
 * focus, so without this it shows what it loaded until it gains focus again, and the other phone's
 * changes seem not to arrive (audit row 67).
 * @module hooks/useReloadAfterPull
 */
import { useEffect, useRef } from 'react';
import { subscribePullApplied } from '../cloud/sync/pullApplied';
/**
 * @param {() => unknown} reload cheap when nothing the screen shows changed, as the focus loaders
 *   are: each compares a cache generation first. Heavy loaders check focus before they start.
 */
export function useReloadAfterPull(reload) {
    const reloadRef = useRef(reload);
    useEffect(() => {
        reloadRef.current = reload;
    }, [reload]);
    useEffect(() => subscribePullApplied(() => {
        void reloadRef.current();
    }), []);
}
