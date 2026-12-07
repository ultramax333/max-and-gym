import translations from './instructions-fr.json';
import type {ReviewedExercise} from './types';

const table: Record<string, string> = translations;
const say = (text: string) => Object.hasOwn(table, text) ? table[text] : text;

/**
 * How-to texts are shown in French, by owner request; names and menus stay in English.
 * Translating on read leaves stored data untouched, and an unknown text stays as written.
 */
export function inFrench<T extends ReviewedExercise>(exercise: T): T {
    return {
        ...exercise,
        setupInstructions: say(exercise.setupInstructions),
        executionSteps: exercise.executionSteps.map(say),
        breathingCue: say(exercise.breathingCue),
        commonMistakes: exercise.commonMistakes.map(say),
    };
}
