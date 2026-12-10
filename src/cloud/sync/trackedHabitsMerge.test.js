import { mergeTrackedHabits, parseCloudTrackedHabits } from './trackedHabitsMerge';

// Row 76: which habits are tracked merges habit by habit, by the time of each habit's last switch.
describe('trackedHabitsMerge', () => {
    it("takes each habit's newer switch, the cloud's at an equal time, and its time", () => {
        const local = { ids: ['workout', 'read_book'], syncTimes: { workout: 30, meditate: 10 } };
        const cloud = { ids: ['meditate'], syncTimes: { workout: 20, meditate: 40, read_book: 5 } };
        expect(mergeTrackedHabits(local, cloud)).toEqual({ ids: ['workout', 'meditate'], syncTimes: { workout: 30, meditate: 40, read_book: 5 } });
        expect(mergeTrackedHabits({ ids: ['workout'], syncTimes: { workout: 9 } }, { ids: [], syncTimes: { workout: 9 } }).ids).toEqual([]);
    });

    it("gives a habit neither side switched the cloud's place", () => {
        expect(mergeTrackedHabits({ ids: ['workout', 'meditate'], syncTimes: {} }, { ids: ['meditate'], syncTimes: {} }))
            .toEqual({ ids: ['meditate'], syncTimes: {} });
    });

    it('reads catalog habits and valid times from the cloud row, and a row from before times as having none', () => {
        expect(parseCloudTrackedHabits({ habit_ids: ['workout', 'not_a_habit', 7], habit_times: { workout: '12', meditate: 0, not_a_habit: 5 } }))
            .toEqual({ ids: ['workout'], syncTimes: { workout: 12 } });
        expect(parseCloudTrackedHabits({ habit_ids: ['meditate'] })).toEqual({ ids: ['meditate'], syncTimes: {} });
    });
});
