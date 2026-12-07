import {isSelectionEligible, SelectionConstraints} from '../exerciseCatalog/selection';
import {ProgramTemplate, TEMPLATE_GOAL} from '../programs/templates';
import {ProgramDetail, ProgramDurationMinutes, ProgramExerciseDetail} from '../programs/types';
import {programDayWorkoutInput, selectionConstraints} from '../programs/workoutSnapshot';
import {effectiveEquipmentTags} from '../workout/equipmentStations';
import {StartWorkoutInput} from '../workout/types';
import {normalizeGeneratorInput, stableHash} from './deterministicGenerator';
import {quickSessionDuration} from './quickSession';
import {CandidateExclusion, GeneratedExercise, GeneratedProgram, GenerationResult, GeneratorCandidate, GeneratorInput} from './types';

// A session built from a ready-made plan. The saved copy of the plan gives every prescription; the only
// things this module decides are how many of its exercises and sets fit in the chosen time.

/** Rounding margin, so the estimate shown never exceeds the chosen number of minutes. */
const FIT_MARGIN_SECONDS = 29;

/** A short session keeps a short warm-up; longer ones keep the low end of the planned 8 to 10 minutes. */
export function templateWarmupSeconds(plannedSeconds: number, minutes: ProgramDurationMinutes): number {
    return Math.min(plannedSeconds, minutes <= 15 ? 180 : minutes <= 30 ? 300 : 480);
}

/** The saved rows this builder may use: the plan's own slots, in the saved order, still holding a plan exercise. */
export function templatePool(template: ProgramTemplate, program: ProgramDetail): ProgramExerciseDetail[] {
    const slots = new Set(template.exercises.map((_, index) => `${template.id}:${index}`));
    const allowed = new Set(template.exercises.map((entry) => entry.exerciseId));
    return (program.days[0]?.exercises ?? []).filter((row) => slots.has(row.id) && allowed.has(row.exerciseId));
}

function setStepFor(template: ProgramTemplate, exerciseId: string): number {
    return template.exercises.find((entry) => entry.exerciseId === exerciseId)?.setStep ?? 1;
}

export function templateExercise(row: ProgramExerciseDetail, candidate: GeneratorCandidate, workingSets: number): GeneratedExercise {
    return {
        exerciseId: row.exerciseId,
        exerciseName: row.exerciseNameSnapshot,
        movementPattern: candidate.movementPattern,
        primaryMuscles: [...candidate.primaryMuscles],
        equipmentTags: effectiveEquipmentTags(candidate),
        requiredEquipmentStations: candidate.requiredEquipmentStations ? [...candidate.requiredEquipmentStations] : undefined,
        primaryEquipmentStation: candidate.primaryEquipmentStation,
        accessDifficulty: candidate.accessDifficulty,
        requiredStationCount: candidate.requiredStationCount,
        role: 'accessory',
        prescription: {...row.prescription, workingSets},
        locked: row.locked,
        alternativeExerciseIds: [],
        score: 0,
        reasons: row.notes ? [row.notes] : [],
    };
}

/** The most sets the builder gives: an exercise alternating sides only ever gets whole pairs. */
function mostSets(template: ProgramTemplate, row: ProgramExerciseDetail): number {
    return row.prescription.workingSets - row.prescription.workingSets % setStepFor(template, row.exerciseId);
}

/** Sets for an exercise swapped in: close to those of the one it replaces, never more than its own plan. */
export function templateReplacementSets(template: ProgramTemplate, row: ProgramExerciseDetail, replacedSets: number): number {
    const most = mostSets(template, row);
    const step = setStepFor(template, row.exerciseId);
    const minimum = Math.min(most, 2);
    return Math.min(most, minimum + Math.floor(Math.max(0, replacedSets - minimum) / step) * step);
}

// The plan's exercises are kept out of the generator on purpose; every other restriction still applies.
// Bodyweight always counts as available: the equipment choice is remembered for all sessions, and leaving it
// unticked there must not silently drop part of the plan. "Never suggest" still removes any exercise.
function isPlanEligible(candidate: GeneratorCandidate, constraints: SelectionConstraints): boolean {
    const equipment = constraints.equipment && [...constraints.equipment, 'body only'];
    return isSelectionEligible({...candidate, generatorEligible: true}, {...constraints, equipment});
}

/** The other exercises of the plan that can take a place in this session, in the plan's order. */
export function templateAlternatives<T extends GeneratorCandidate>(template: ProgramTemplate, saved: ProgramDetail, library: T[], selectedIds: Iterable<string>, constraints: SelectionConstraints = {}): T[] {
    const selected = new Set(selectedIds);
    return templatePool(template, saved)
        .filter((row) => !selected.has(row.exerciseId) && mostSets(template, row) > 0)
        .flatMap((row) => library.filter((entry) => entry.id === row.exerciseId && isPlanEligible(entry, constraints)));
}

/** A plan exercise with its own saved prescription, note and load, to swap into a running workout. */
export function templateReplacementEntry(template: ProgramTemplate, saved: ProgramDetail, exerciseId: string, replacedSets: number): StartWorkoutInput['exercises'][number] | undefined {
    const row = templatePool(template, saved).find((entry) => entry.exerciseId === exerciseId);
    if (!row) return undefined;
    const prescription = {...row.prescription, workingSets: templateReplacementSets(template, row, replacedSets)};
    return programDayWorkoutInput(saved.name, {...saved.days[0], exercises: [{...row, prescription}]}).exercises[0];
}

export function generateTemplateSession(rawInput: GeneratorInput, template: ProgramTemplate, saved: ProgramDetail, library: GeneratorCandidate[]): GenerationResult {
    const input = normalizeGeneratorInput({...rawInput, frequency: 1});
    const minutes = input.durationMinutes;
    const exclusions: CandidateExclusion[] = [];
    const available = templatePool(template, saved).flatMap((row) => {
        const candidate = library.find((entry) => entry.id === row.exerciseId);
        if (candidate && isPlanEligible(candidate, selectionConstraints(input))) return [{row, candidate}];
        exclusions.push({exerciseId: row.exerciseId, role: 'accessory', reasonCode: 'UNAVAILABLE', reason: 'Blocked by you or equipment not available.'});
        return [];
    });
    const placeable = available.filter(({row}) => mostSets(template, row) > 0);
    if (!placeable.length) return {ok: false, code: 'NO_VALID_CANDIDATE', message: 'No exercise of this session is available. Check your blocked exercises and equipment.', exclusions};

    const warmup = templateWarmupSeconds(saved.days[0].warmupSeconds, minutes);
    const durationFor = (exercises: GeneratedExercise[]) => quickSessionDuration(exercises, minutes, input.exerciseTimingProfiles, {warmupSeconds: warmup, restSeconds: input.sessionRestSeconds});
    const fits = (exercises: GeneratedExercise[]) => durationFor(exercises).total <= minutes * 60 + FIT_MARGIN_SECONDS;

    // The plan's order is the priority: first as many of its exercises as fit with two sets each…
    const exercises: GeneratedExercise[] = [];
    for (const {row, candidate} of placeable) {
        const next = templateExercise(row, candidate, Math.min(mostSets(template, row), 2));
        if (exercises.length && !fits([...exercises, next])) break;
        exercises.push(next);
    }
    // …then the planned sets come back one round at a time, from the top.
    let added = true;
    while (added) {
        added = false;
        for (const [index, exercise] of exercises.entries()) {
            const workingSets = Math.min(mostSets(template, placeable[index].row), exercise.prescription.workingSets + setStepFor(template, exercise.exerciseId));
            if (workingSets === exercise.prescription.workingSets) continue;
            const next = {...exercise, prescription: {...exercise.prescription, workingSets}};
            if (!fits(exercises.map((entry) => entry === exercise ? next : entry))) continue;
            exercises[index] = next;
            added = true;
        }
    }

    const day = {name: saved.days[0].name, emphasis: saved.days[0].emphasis, targetDurationMinutes: minutes, warmup: [], conditioning: {kind: 'low-impact' as const, name: 'No finisher added', seconds: 0}, exercises, duration: durationFor(exercises), warnings: []};
    const explanation = {normalizedInput: input, selections: exercises.map((entry) => ({exerciseId: entry.exerciseId, role: entry.role, score: 0, reasons: entry.reasons})), exclusions, warnings: [], weeklyPatterns: {}, weeklyMuscles: {}};
    const program: GeneratedProgram = {name: saved.name, frequency: 1, durationMinutes: minutes, seed: input.seed, generatorVersion: input.generatorVersion, sessionRestSeconds: input.sessionRestSeconds, sessionContext: {zone: template.trainingZone, goal: TEMPLATE_GOAL}, identityHash: stableHash(JSON.stringify({input, day, explanation})), days: [day], explanation};
    return {ok: true, program};
}

/**
 * The workout for a previewed session. Everything but the order and the number of sets is read again from the
 * saved plan, so logged weights and repetitions carry over. Sets removed to fit the time are not saved.
 */
export function templateWorkoutInput(saved: ProgramDetail, preview: GeneratedProgram): StartWorkoutInput {
    const day = saved.days[0];
    const exercises = preview.days[0].exercises.flatMap((entry) => {
        const row = day.exercises.find((candidate) => candidate.prescriptionId === entry.prescription.id);
        return row ? [{...row, prescription: {...row.prescription, workingSets: entry.prescription.workingSets}}] : [];
    });
    return {
        ...programDayWorkoutInput(saved.name, {...day, targetDurationMinutes: preview.days[0].targetDurationMinutes, exercises}),
        restOverrideSeconds: preview.sessionRestSeconds,
        trainingContext: preview.sessionContext,
        selectionConstraints: selectionConstraints(preview.explanation.normalizedInput),
    };
}
