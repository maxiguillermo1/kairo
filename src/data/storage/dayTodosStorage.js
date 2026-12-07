/**
 * @fileoverview Per-day reminders, as the Reminders screens and Today's extension name them. Reminders
 * live in `tasksStorage` (day shards under `kairo.tasks.day.<date>`), which migrated the old
 * `kairo.dayTodos` record once; these names stay for the UI's storage façade.
 * @module data/storage/dayTodosStorage
 */
import { addTaskForDate, clearCompletedTasksForDate, deleteTaskForDate, getTasksForDate, reorderOpenTasksForDate, resetTasksStorageSessionStateForTests, setTaskDoneForDate, setTaskReminderForDate, } from './tasksStorage';
export async function getDayTodosForDate(date) {
    return getTasksForDate(date);
}
export async function addDayTodo(date, titleRaw) {
    return addTaskForDate(date, titleRaw);
}
export async function setDayTodoReminder(date, id, reminderMinutes) {
    return setTaskReminderForDate(date, id, reminderMinutes);
}
export async function setDayTodoDone(date, id, done) {
    return setTaskDoneForDate(date, id, done);
}
export async function deleteDayTodo(date, id) {
    return deleteTaskForDate(date, id);
}
export async function clearCompletedDayTodos(date) {
    return clearCompletedTasksForDate(date);
}
export async function reorderOpenDayTodos(date, openIdsInOrder) {
    return reorderOpenTasksForDate(date, openIdsInOrder);
}
/** @internal Jest only: drops the session caches so the next read comes from disk. */
export function resetDayTodosStorageSessionStateForTests() {
    resetTasksStorageSessionStateForTests();
}
