/**
 * @fileoverview Run work once the current JavaScript work finishes, and let the caller cancel it.
 * @module lib/utils/afterCurrentWork
 *
 * Since React Native 0.81, `InteractionManager.runAfterInteractions` is a stub. It runs the task on the
 * next `setImmediate`, without waiting for animations or touches, and a throw still reaches React
 * Native's error handler (`node_modules/react-native/Libraries/Interaction/InteractionManagerStub.js`).
 * React Native 0.87 removes InteractionManager, so the app's deferred loads use this and keep that
 * timing and that error path. For work that must wait for layout, use `afterNextFrame`.
 */

/**
 * Runs `task` on the next `setImmediate`. A throw is not caught here, so React Native reports it.
 * @param {() => void} task
 * @returns {{ cancel: () => void }}
 */
export function afterCurrentWork(task) {
    const id = setImmediate(task);
    return { cancel: () => clearImmediate(id) };
}
