/**
 * @fileoverview afterCurrentWork keeps the timing and the error path InteractionManager's stub gave the app.
 */
import { afterCurrentWork } from './afterCurrentWork';

const nextImmediate = () => new Promise((resolve) => setImmediate(resolve));

describe('afterCurrentWork', () => {
    it('runs the task after the current work, on the next setImmediate', async () => {
        const ran = jest.fn();
        afterCurrentWork(ran);
        await Promise.resolve();
        expect(ran).not.toHaveBeenCalled();
        await nextImmediate();
        expect(ran).toHaveBeenCalledTimes(1);
    });

    it('runs nothing once cancelled', async () => {
        const ran = jest.fn();
        afterCurrentWork(ran).cancel();
        await nextImmediate();
        await nextImmediate();
        expect(ran).not.toHaveBeenCalled();
    });

    it('lets a throw escape the task, so React Native reports it as it did for the stub', () => {
        jest.useFakeTimers();
        try {
            afterCurrentWork(() => {
                throw new Error('boom');
            });
            expect(() => jest.runOnlyPendingTimers()).toThrow('boom');
        }
        finally {
            jest.useRealTimers();
        }
    });
});
