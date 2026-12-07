import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {DexieDB} from '../db/db';
import {ExerciseCatalogRepository} from '../exerciseCatalog/ExerciseCatalogRepository';
import {ProgramRepository} from '../programs/ProgramRepository';
import {PROGRAM_TEMPLATES} from '../programs/templates';
import {ProgramDurationMinutes} from '../programs/types';
import {programDayWorkoutInput} from '../programs/workoutSnapshot';
import {DexieWorkoutRepository} from '../workout/DexieWorkoutRepository';
import {QUICK_SESSION_DURATIONS} from './quickSession';
import {generateTemplateSession, templateAlternatives, templateReplacementEntry, templateReplacementSets, templateWorkoutInput} from './templateSession';
import {GeneratorInput} from './types';

describe('session built from a ready-made plan', () => {
    const template = PROGRAM_TEMPLATES[0];
    const ids = template.exercises.map((entry) => entry.exerciseId);
    let db: DexieDB;
    let programs: ProgramRepository;
    let catalog: ExerciseCatalogRepository;
    let workouts: DexieWorkoutRepository;

    beforeEach(async () => {
        localStorage.setItem('userName', 'Default User');
        await Dexie.delete('weightlog');
        db = new DexieDB();
        programs = new ProgramRepository(db);
        catalog = new ExerciseCatalogRepository(db);
        workouts = new DexieWorkoutRepository(db);
        await catalog.ensureSeed();
    });

    afterEach(async () => { db.close(); await Dexie.delete('weightlog'); localStorage.clear(); });

    const saved = () => programs.addTemplate(template, (id) => catalog.get(id));
    const request = (durationMinutes: ProgramDurationMinutes, change: Partial<GeneratorInput> = {}): GeneratorInput => ({frequency: 1, durationMinutes, goal: 'balanced', equipment: ['barbell', 'machine', 'body only'], priorityMuscles: [], variation: 'moderate', blockedExerciseIds: [], blockedTags: [], favouriteExerciseIds: [], neverSuggestExerciseIds: [], stableExercises: [], coreMinutes: 10, lowBackComfortWarmup: true, seed: 'plan', generatorVersion: 'test', exerciseSeedVersion: 'test', programSeedVersion: 'test', ...change});
    const build = async (minutes: ProgramDurationMinutes, change: Partial<GeneratorInput> = {}) => {
        const result = generateTemplateSession(request(minutes, change), template, await saved(), await catalog.list());
        if (!result.ok) throw new Error(result.message);
        return result.program;
    };
    const plan = (program: Awaited<ReturnType<typeof build>>) => program.days[0].exercises.map((entry) => [ids.indexOf(entry.exerciseId), entry.prescription.workingSets]);

    it.each([
        [15, [[0, 3], [1, 2]]],
        [30, [[0, 2], [1, 3], [2, 2], [3, 2], [4, 2]]],
        [45, [[0, 3], [1, 2], [2, 2], [3, 2], [4, 2], [5, 2], [6, 2], [7, 2]]],
        [60, [[0, 3], [1, 3], [2, 3], [3, 3], [4, 3], [5, 3], [6, 3], [7, 4]]],
    ] as const)('fits %i minutes in the order of the plan', async (minutes, expected) => {
        expect(plan(await build(minutes))).toEqual(expected);
    });

    it('never shows an estimate above the chosen time and keeps a warm-up in it', async () => {
        for (const minutes of QUICK_SESSION_DURATIONS) {
            const {duration} = (await build(minutes)).days[0];
            expect(Math.round(duration.total / 60)).toBeLessThanOrEqual(minutes);
            expect(duration.warmup).toBeGreaterThanOrEqual(180);
            expect(duration.total).toBe(duration.warmup + duration.execution + duration.rest + duration.setup + duration.transitions);
        }
    });

    it('keeps the planned repetitions, holds, effort, rest and notes at every length, without a load', async () => {
        for (const minutes of QUICK_SESSION_DURATIONS) {
            for (const entry of (await build(minutes)).days[0].exercises) {
                const planned = template.exercises.find((candidate) => candidate.exerciseId === entry.exerciseId)!;
                expect(entry.prescription).toMatchObject({repsMin: planned.reps ?? 1, repsMax: planned.reps ?? 1, targetRir: planned.rir, restSeconds: planned.restSeconds, holdSeconds: planned.holdSeconds, loadReferenceKg: 0});
                expect(entry.prescription.workingSets).toBeLessThanOrEqual(planned.sets);
                expect(entry.reasons).toEqual([planned.note]);
            }
        }
    });

    it('fits fewer exercises with a longer session rest and leaves the planned rest in the plan', async () => {
        const planned = await build(45);
        const longer = await build(45, {sessionRestSeconds: 180});
        expect(longer.days[0].exercises.length).toBeLessThan(planned.days[0].exercises.length);
        expect(longer.days[0].exercises[0].prescription.restSeconds).toBe(90);
        expect(templateWorkoutInput(await saved(), longer).restOverrideSeconds).toBe(180);
        expect(templateWorkoutInput(await saved(), planned).restOverrideSeconds).toBeUndefined();
    });

    it('leaves out blocked exercises and missing equipment, and takes nothing from outside the plan', async () => {
        await catalog.updatePreference(ids[0], {neverSuggest: true});
        await programs.addExercise({dayId: (await saved()).days[0].id, exerciseId: 'fedb:Barbell_Squat', exerciseName: 'Barbell Squat', movementPattern: 'squat', primaryMuscles: ['quadriceps'], defaultRestSeconds: 90, defaultReps: {min: 5, max: 5}});
        const program = await build(60, {equipment: ['barbell', 'body only']});
        expect(program.days[0].exercises.map((entry) => ids.indexOf(entry.exerciseId))).toEqual([1, 4, 5, 7]);
        expect(program.explanation.exclusions.map((entry) => ids.indexOf(entry.exerciseId))).toEqual([0, 2, 3, 6]);
    });

    it('keeps the bodyweight exercises of the plan when bodyweight is not ticked', async () => {
        const program = await build(60, {equipment: ['barbell']});
        expect(program.days[0].exercises.map((entry) => ids.indexOf(entry.exerciseId))).toEqual([0, 1, 4, 5, 7]);
    });

    it('starts a rated workout with the session notes and the saved plan untouched', async () => {
        const input = templateWorkoutInput(await saved(), await build(15));
        expect(input).toMatchObject({plannedDurationSeconds: 900, programId: template.id, trainingContext: {zone: 'knee', goal: 'plan'}, notes: template.notes});
        const session = await workouts.startProgramDay(input, 'start-1');
        expect(session.sets).toHaveLength(5);
        expect(session.session.notesSnapshot).toBe(template.notes);
        expect(session.exercises.map((entry) => [entry.notesSnapshot, entry.programScopedLoadSnapshot, entry.programExerciseId])).toEqual([[template.exercises[0].note, true, `${template.id}:0`], [template.exercises[1].note, true, `${template.id}:1`]]);
        expect((await saved()).days[0].exercises.map((entry) => entry.prescription.workingSets)).toEqual(template.exercises.map((entry) => entry.sets));
    });

    it('remembers weight, repetitions, rest and hold times from one short session to the next', async () => {
        let session = await workouts.startProgramDay(templateWorkoutInput(await saved(), await build(15)), 'start-1');
        session = await workouts.completeSet({sessionId: session.session.id, setId: session.session.currentSetId, operationId: 'set-1', actualLoadKg: 42.5, actualReps: 12});
        await workouts.finish(session.session.id, 'finish-1');
        await programs.updatePrescription(`${template.id}:1:prescription`, {holdSeconds: 30, restSeconds: 45});

        const next = await build(60);
        expect(next.days[0].exercises[0].prescription).toMatchObject({workingSets: 3, loadReferenceKg: 42.5, repsMin: 12, repsMax: 12});
        expect(next.days[0].exercises[1].prescription).toMatchObject({holdSeconds: 30, restSeconds: 45});
        const started = await workouts.startProgramDay(templateWorkoutInput(await saved(), next), 'start-2');
        const hip = started.sets.filter((set) => set.sessionExerciseId === started.exercises[0].id);
        expect(hip.map((set) => [set.targetLoadKg, set.targetRepsMin])).toEqual([[42.5, 12], [42.5, 12], [42.5, 12]]);
    });

    it('can also be rated when started from the saved session', async () => {
        const program = await saved();
        expect(programDayWorkoutInput(program.name, program.days[0]).trainingContext).toEqual({zone: 'knee', goal: 'plan'});
    });

    const countSets = (session: {exercises: {id: string; exerciseId: string}[]; sets: {sessionExerciseId: string}[]}) => session.exercises.map((exercise) => [ids.indexOf(exercise.exerciseId), session.sets.filter((set) => set.sessionExerciseId === exercise.id).length]);
    const start = async (minutes: ProgramDurationMinutes) => workouts.startProgramDay(templateWorkoutInput(await saved(), await build(minutes)), `start-${minutes}`);
    const swap = async (session: Awaited<ReturnType<typeof start>>, exerciseId: string, operationId = 'swap-1') => {
        const planned = templateReplacementEntry(template, await saved(), exerciseId, 3)!;
        return workouts.replaceExercise({sessionId: session.session.id, sessionExerciseId: session.exercises[0].id, operationId, replacementExerciseId: exerciseId, replacementExerciseName: planned.exerciseName, planned, reason: 'user-choice'});
    };

    it('adds a set to one exercise only, for this session only', async () => {
        const session = await start(60);
        const operation = {sessionId: session.session.id, currentSessionExerciseId: session.exercises[0].id, operationId: 'add-1'};
        const added = await workouts.adjustWorkingSets(operation);
        await workouts.adjustWorkingSets(operation);
        expect(added.reducedExerciseName).toBeUndefined();
        const after = (await workouts.get(session.session.id))!;
        expect(countSets(after)).toEqual(countSets(session).map(([id, count]) => [id, id === 0 ? count + 1 : count]));
        expect((await saved()).days[0].exercises.map((entry) => entry.prescription.workingSets)).toEqual(template.exercises.map((entry) => entry.sets));
    });

    it('removes a set without giving it to another exercise, even an unlocked one with time left', async () => {
        const session = await start(60);
        await db.sessionExercise.where('sessionId').equals(session.session.id).modify({lockedSnapshot: false});
        const removed = await workouts.adjustWorkingSets({sessionId: session.session.id, currentSessionExerciseId: session.exercises[0].id, delta: -1, operationId: 'remove-1'});
        expect(removed.addedExerciseName).toBeUndefined();
        expect(countSets(removed.snapshot)).toEqual(countSets(session).map(([id, count]) => [id, id === 0 ? count - 1 : count]));
    });

    it('swaps in another plan exercise with its own prescription, note and memory', async () => {
        await saved();
        await programs.updatePrescription(`${template.id}:2:prescription`, {loadReferenceKg: 60, repsMin: 18, repsMax: 18});
        const session = await start(15);
        expect(templateAlternatives(template, await saved(), await catalog.list(), session.exercises.map((entry) => entry.exerciseId)).map((entry) => ids.indexOf(entry.id))).toEqual([2, 3, 4, 5, 6, 7]);

        let swapped = await swap(session, ids[2]);
        const exercise = swapped.exercises[0];
        expect(exercise).toMatchObject({exerciseId: ids[2], programExerciseId: `${template.id}:2`, programScopedLoadSnapshot: true, notesSnapshot: template.exercises[2].note});
        const sets = swapped.sets.filter((set) => set.sessionExerciseId === exercise.id);
        expect(sets.map((set) => [set.targetLoadKg, set.targetRepsMin, set.targetRir, set.restSeconds])).toEqual([[60, 18, 4, 90], [60, 18, 4, 90], [60, 18, 4, 90]]);
        // The screen sees a new set, so it cannot keep what was typed for the replaced exercise.
        expect(swapped.session.currentSetId).toBe(sets[0].id);
        expect(session.sets.map((set) => set.id)).not.toContain(sets[0].id);

        swapped = await workouts.completeSet({sessionId: swapped.session.id, setId: sets[0].id, operationId: 'set-1', actualLoadKg: 65, actualReps: 16});
        const rows = (await saved()).days[0].exercises;
        expect(rows[2].prescription).toMatchObject({loadReferenceKg: 65, repsMin: 16});
        expect(rows[0].prescription).toMatchObject({loadReferenceKg: 0, repsMin: 15});
    });

    it('swaps in a hold with its saved time and an even number of side sets', async () => {
        await saved();
        await programs.updatePrescription(`${template.id}:7:prescription`, {holdSeconds: 20});
        const swapped = await swap(await start(15), ids[7]);
        const sets = swapped.sets.filter((set) => set.sessionExerciseId === swapped.exercises[0].id);
        expect(sets.map((set) => set.targetSeconds)).toEqual([20, 20]);
    });

    it('refuses anything that is not an exercise of the saved plan', async () => {
        const session = await start(15);
        const base = {sessionId: session.session.id, sessionExerciseId: session.exercises[0].id, replacementExerciseId: 'fedb:Barbell_Squat', replacementExerciseName: 'Barbell Squat', reason: 'user-choice' as const};
        await expect(workouts.replaceExercise({...base, operationId: 'free-swap'})).rejects.toThrow('only accepts its own exercises');
        const planned = {...templateReplacementEntry(template, await saved(), ids[2], 3)!, exerciseId: 'fedb:Barbell_Squat'};
        await expect(workouts.replaceExercise({...base, planned, operationId: 'forged-swap'})).rejects.toThrow('only accepts its own exercises');
    });

    it('only ever gives the alternating side exercise an even number of sets, or leaves it out', async () => {
        for (const planned of [6, 5, 3, 1]) {
            await saved();
            await programs.updatePrescription(`${template.id}:7:prescription`, {workingSets: planned});
            for (const minutes of QUICK_SESSION_DURATIONS) {
                for (const sessionRestSeconds of [undefined, 30, 120]) {
                    const side = (await build(minutes, {sessionRestSeconds})).days[0].exercises.find((entry) => entry.exerciseId === ids[7]);
                    if (side) expect(side.prescription.workingSets % 2).toBe(0);
                }
            }
        }
    }, 30000);

    it('replaces the untouched side count in a saved note and keeps an edited one', async () => {
        const previousNote = template.exercises[7].earlier!.at(-1)!.note;
        await saved();
        await programs.updateExercise(`${template.id}:7`, {notes: previousNote});
        expect((await saved()).days[0].exercises[7].notes).toBe(template.exercises[7].note);
        expect(template.exercises[7].note).not.toContain('(3');
        await programs.updateExercise(`${template.id}:7`, {notes: 'My own note.'});
        expect((await saved()).days[0].exercises[7].notes).toBe('My own note.');
    });

    it('keeps both sides equal when an exercise is swapped into a shorter slot', async () => {
        const rows = (await saved()).days[0].exercises;
        expect(templateReplacementSets(template, rows[7], 3)).toBe(2);
        expect(templateReplacementSets(template, rows[7], 5)).toBe(4);
        expect(templateReplacementSets(template, rows[1], 3)).toBe(3);
        expect(templateReplacementSets(template, rows[0], 6)).toBe(3);
    });
});
