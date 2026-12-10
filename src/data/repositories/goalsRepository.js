/**
 * @fileoverview Repository façade for goals.
 * @module data/repositories/goalsRepository
 */
import * as goalsImpl from '../storage/goalsStorage';
export * from '../storage/goalsStorage';
export const goalsRepository = {
    getGoals: goalsImpl.getGoals,
    createGoal: goalsImpl.createGoal,
    addGoalProgress: goalsImpl.addGoalProgress,
    setGoalLength: goalsImpl.setGoalLength,
    resumeGoal: goalsImpl.resumeGoal,
    archiveGoal: goalsImpl.archiveGoal,
    completeGoal: goalsImpl.completeGoal,
    deleteGoal: goalsImpl.deleteGoal,
};
