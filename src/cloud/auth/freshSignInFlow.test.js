/**
 * @fileoverview Order of the first sign-in flow. Its behavior (the device and the cloud end with
 * the union of both) is tested end to end in src/cloud/sync/syncDesign.prototype.test.js, "row 41".
 * @module cloud/auth/freshSignInFlow.test
 */
import { runFreshSignInFlow } from './freshSignInFlow';
import { runInitialCloudRestore } from '../sync/syncEngine';
import { pushOutboxToCloud } from '../sync/cloudPush';
import { registerKairoCloudPullApplier } from '../../data/sync/cloudPullApplier';
import { enqueueFullLocalSnapshotForCloud } from '../../data/sync/cloudSnapshotEnqueue';
import { captureLocalBeforeFirstSignIn, hasLocalData, mergeCapturedIntoLocal } from '../../data/sync/firstSignInMerge';
jest.mock('../sync/syncEngine', () => ({ runInitialCloudRestore: jest.fn() }));
jest.mock('../sync/cloudPush', () => ({ pushOutboxToCloud: jest.fn() }));
jest.mock('../../data/sync/cloudPullApplier', () => ({ registerKairoCloudPullApplier: jest.fn() }));
jest.mock('../../data/sync/cloudSnapshotEnqueue', () => ({ enqueueFullLocalSnapshotForCloud: jest.fn() }));
jest.mock('../../data/sync/firstSignInMerge', () => ({
    captureLocalBeforeFirstSignIn: jest.fn(),
    hasLocalData: jest.fn(),
    mergeCapturedIntoLocal: jest.fn(),
}));
const session = { user: { id: 'user-1' } };
const captured = { moodCount: 1 };
describe('runFreshSignInFlow', () => {
    let order;
    beforeEach(() => {
        jest.clearAllMocks();
        order = [];
        const step = (name, value) => async () => {
            order.push(name);
            return value;
        };
        registerKairoCloudPullApplier.mockImplementation(step('register'));
        captureLocalBeforeFirstSignIn.mockImplementation(step('capture', captured));
        runInitialCloudRestore.mockImplementation(step('restore'));
        mergeCapturedIntoLocal.mockImplementation(step('merge'));
        enqueueFullLocalSnapshotForCloud.mockImplementation(step('enqueue'));
        pushOutboxToCloud.mockImplementation(step('push', { remaining: 0 }));
    });
    it("reads the device's data before the restore, merges it back after, then uploads", async () => {
        hasLocalData.mockReturnValue(true);
        await runFreshSignInFlow(session);
        expect(order).toEqual(['register', 'capture', 'restore', 'merge', 'enqueue', 'push']);
        expect(mergeCapturedIntoLocal).toHaveBeenCalledWith(captured);
        // Row 48: the upload is limited to what the device held before the restore.
        expect(enqueueFullLocalSnapshotForCloud).toHaveBeenCalledWith(captured);
        expect(runInitialCloudRestore).toHaveBeenCalledWith(session.user);
        expect(pushOutboxToCloud).toHaveBeenCalledWith(session.user);
    });
    it('uploads nothing when the device made nothing before signing in', async () => {
        hasLocalData.mockReturnValue(false);
        await runFreshSignInFlow(session);
        expect(order).toEqual(['register', 'capture', 'restore']);
    });
});
