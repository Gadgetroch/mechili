/** Which lessons this player has won — kept on this device only. */
const DONE_KEY = 'melodan.tutorial.done';

/** the Tutorial page's lessons (its buttons tutorial-<id>) */
export const TUTORIAL_LESSONS: readonly number[] = [1, 2, 3, 4, 6, 7];

/** is any lesson still unwon (the main menu's Tutorial calls for attention then) */
export function tutorialUnfinished(): boolean {
    const done = new Set(doneTutorialLessons());
    return TUTORIAL_LESSONS.some((id) => !done.has(id));
}

export function doneTutorialLessons(): number[] {
    try {
        const raw = JSON.parse(localStorage.getItem(DONE_KEY) ?? '[]') as unknown;
        return Array.isArray(raw) ? raw.filter((n): n is number => typeof n === 'number') : [];
    } catch {
        return [];
    }
}

export function markTutorialLessonDone(id: number): void {
    const done = doneTutorialLessons();
    if (done.includes(id)) return;
    done.push(id);
    try {
        localStorage.setItem(DONE_KEY, JSON.stringify(done));
    } catch {
        /* private mode: the tick is just not kept */
    }
}
