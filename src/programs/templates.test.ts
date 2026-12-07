import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {DexieDB} from '../db/db';
import {ExerciseCatalogRepository} from '../exerciseCatalog/ExerciseCatalogRepository';
import {DEFAULT_EXERCISE_LOADS_META_KEY, DexieWorkoutRepository} from '../workout/DexieWorkoutRepository';
import {ProgramRepository} from './ProgramRepository';
import {PROGRAM_TEMPLATES} from './templates';
import {programDayWorkoutInput} from './workoutSnapshot';

describe('ready-made program templates', () => {
    const template = PROGRAM_TEMPLATES[0];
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

    const add = () => programs.addTemplate(template, (id) => catalog.get(id));
    const input = async () => { const program = await add(); return programDayWorkoutInput(program.name, program.days[0]); };

    const firstVersion = {...template, notes: template.previousNotes!, exercises: template.exercises.map((entry) => ({...entry, exerciseId: entry.previous!.exerciseId, note: entry.previous!.note, previous: undefined}))};

    it('brings a copy saved by the first version up to date', async () => {
        await programs.addTemplate(firstVersion, (id) => catalog.get(id));
        const updated = await add();
        expect(updated.days[0].exercises.map((entry) => entry.exerciseId)).toEqual(template.exercises.map((entry) => entry.exerciseId));
        expect(updated.days[0].exercises.map((entry) => entry.notes)).toEqual(template.exercises.map((entry) => entry.note));
        expect(updated.days[0].exercises[2].exerciseNameSnapshot).toBe('Leg Press · Knee (stop at 45°)');
        expect(updated.days[0].notes).toBe(template.notes);
    });

    it('keeps notes and exercises the user changed', async () => {
        await programs.addTemplate(firstVersion, (id) => catalog.get(id));
        await programs.updateExercise(`${template.id}:2`, {notes: 'Stop at 30°.'});
        await db.programExercise.update(`${template.id}:6`, {exerciseId: 'fedb:Lying_Leg_Curls'});
        const updated = await add();
        expect(updated.days[0].exercises[2]).toMatchObject({exerciseId: 'maxgym:knee-leg-press', notes: 'Stop at 30°.'});
        expect(updated.days[0].exercises[6].exerciseId).toBe('fedb:Lying_Leg_Curls');
    });

    it('uses its own copies, which the generator never picks', async () => {
        for (const entry of template.exercises) {
            const exercise = await catalog.get(entry.exerciseId);
            expect(exercise).toMatchObject({source: 'maxgym', generatorEligible: false});
        }
    });
    it('adds every exercise once, even when tapped twice', async () => {
        const first = await add();
        const second = await add();
        expect(second.id).toBe(first.id);
        expect(second.days[0].exercises.map((entry) => entry.exerciseId)).toEqual(template.exercises.map((entry) => entry.exerciseId));
        expect(await db.programExercise.count()).toBe(template.exercises.length);
    });

    it('starts a workout with timed holds, notes and no usual load', async () => {
        await db.appMeta.put({key: DEFAULT_EXERCISE_LOADS_META_KEY, value: JSON.stringify({'maxgym:knee-leg-press': 140}), updatedAt: new Date().toISOString()});
        const session = await workouts.startProgramDay(await input(), 'start-1');
        const bySlot = (exerciseId: string) => {
            const exercise = session.exercises.find((entry) => entry.exerciseId === exerciseId)!;
            return {exercise, sets: session.sets.filter((set) => set.sessionExerciseId === exercise.id)};
        };
        const wall = bySlot('maxgym:wall-sit');
        expect(wall.sets).toHaveLength(5);
        expect(wall.sets.every((set) => set.targetSeconds === 40)).toBe(true);
        const press = bySlot('maxgym:knee-leg-press');
        expect(press.sets.every((set) => set.targetLoadKg === 0)).toBe(true);
        expect(press.exercise.notesSnapshot).toContain('45°');
        expect(session.session.notesSnapshot).toContain('PAIN RULE');
    });

    it('remembers its own loads and records hold seconds without counting repetitions', async () => {
        const workoutInput = await input();
        let session = await workouts.startProgramDay(workoutInput, 'start-1');
        const first = session.sets.find((set) => set.id === session.session.currentSetId)!;
        session = await workouts.completeSet({sessionId: session.session.id, setId: first.id, operationId: 'set-1', actualLoadKg: 40, actualReps: 15});
        const wall = session.exercises.find((entry) => entry.exerciseId === 'maxgym:wall-sit')!;
        await workouts.switchExercise(session.session.id, wall.id);
        session = (await workouts.get(session.session.id))!;
        session = await workouts.completeSet({sessionId: session.session.id, setId: session.session.currentSetId, operationId: 'set-2', actualLoadKg: 0, actualReps: 0, actualSeconds: 35});
        await workouts.finish(session.session.id, 'finish-1');

        const holdHistory = await workouts.exerciseHistoryList('maxgym:wall-sit');
        expect(holdHistory[0].sets[0]).toMatchObject({reps: 0, seconds: 35});

        const next = await workouts.startProgramDay(workoutInput, 'start-2');
        const hip = next.exercises.find((entry) => entry.exerciseId === 'maxgym:knee-hip-thrust')!;
        expect(next.sets.find((set) => set.sessionExerciseId === hip.id)!.targetLoadKg).toBe(40);
    });
});
