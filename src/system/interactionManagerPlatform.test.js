/**
 * @fileoverview Pins what InteractionManager does on this React Native version.
 *
 * React Native 0.81.5 defaults the `disableInteractionManager` feature flag to true, so
 * `InteractionManager` is a stub: `runAfterInteractions` runs on the next `setImmediate` and
 * does not wait for animations or touches. CLAUDE.md and docs/AGENTS.md rely on this.
 * If a React Native upgrade changes it, this test fails and those docs need revisiting.
 */
import { InteractionManager } from 'react-native';
describe('InteractionManager on this React Native version', () => {
    it('runs runAfterInteractions callbacks even while an interaction is in progress', async () => {
        const handle = InteractionManager.createInteractionHandle();
        const ran = jest.fn();
        InteractionManager.runAfterInteractions(ran);
        await new Promise((resolve) => setImmediate(resolve));
        await new Promise((resolve) => setImmediate(resolve));
        expect(ran).toHaveBeenCalledTimes(1);
        InteractionManager.clearInteractionHandle(handle);
    });
});
