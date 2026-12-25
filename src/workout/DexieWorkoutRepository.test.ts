import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {DexieDB} from '../db/db';
import {DEFAULT_EXERCISE_LOADS_META_KEY, DexieWorkoutRepository, WorkoutDomainError} from './DexieWorkoutRepository';
import {ProgramRepository} from '../programs/ProgramRepository';
import {programDayWorkoutInput} from '../programs/workoutSnapshot';
import {StartWorkoutInput} from './types';
import {orderByEquipment} from './equipmentStations';

describe('DexieWorkoutRepository', () => {
    let db: DexieDB;
    let nowMs: number;
    let idSequence: number;
    let repository: DexieWorkoutRepository;

    beforeEach(async () => {
        localStorage.setItem('userName', 'Default User');
        await Dexie.delete('weightlog');
        nowMs = Date.parse('2026-08-06T18:00:00.000Z');
        idSequence = 0;
        db = new DexieDB();
        repository = new DexieWorkoutRepository(db, {
            now: () => new Date(nowMs),
            id: () => `id-${++idSequence}`,
        });
    });

    afterEach(async () => {
        db.close();
        await Dexie.delete('weightlog');
        localStorage.clear();
    });

    it('creates one active session transactionally and replays the same operation', async () => {
        const first = await repository.startSample('start-1');
        const replay = await repository.startSample('start-1');
        expect(replay.session.id).toBe(first.session.id);
        expect(await db.workoutSession.count()).toBe(1);
        expect(first.sets).toHaveLength(6);
        await expect(repository.startSample('start-2')).rejects.toMatchObject({code: 'WORKOUT_ACTIVE_SESSION_CONFLICT'});
    });

    it('snapshots planned duration independently from actual elapsed time', async () => {
        const started = await repository.startProgramDay({name: 'Timed workout', plannedDurationSeconds: 2400, exercises: [{exerciseId: 'curl', exerciseName: 'Curl', prescriptionSnapshot: '1 x 10', workingSets: 1, repsMin: 10, repsMax: 10, targetLoadKg: 10, targetRir: 2, restSeconds: 60}]}, 'timed-start');
        expect(started.session.plannedDurationSeconds).toBe(2400);
        nowMs += 35 * 60_000;
        const finished = await repository.finish(started.session.id, 'timed-finish');
        expect(finished.session.elapsedSeconds).toBe(2100);
        expect(finished.session.plannedDurationSeconds).toBe(2400);
    });

    it('persists chosen station order and resumes it without changing prescriptions', async () => {
        const prescription = {prescriptionSnapshot: '3 x 8', workingSets: 3, repsMin: 8, repsMax: 12, targetLoadKg: 12, targetRir: 2, restSeconds: 90};
        const exercises = orderByEquipment([
            {...prescription, exerciseId: 'curl', exerciseName: 'Curl', equipmentTags: ['dumbbell']},
            {...prescription, exerciseId: 'fedb:Dumbbell_Bench_Press', exerciseName: 'Bench press', equipmentTags: ['dumbbell']},
        ], ['bench', 'dumbbell']);
        const constraints = {equipment:['dumbbell'], blockedExerciseIds:['excluded'], blockedTags:['floor']};
        const started = await repository.startProgramDay({name: 'Equipment session', plannedDurationSeconds: 2400, exercises, selectionConstraints:constraints}, 'equipment-start');
        constraints.equipment.push('machine');
        const retry = await repository.startProgramDay({name: 'Equipment session', plannedDurationSeconds: 2400, exercises}, 'equipment-start');
        expect(retry.session.id).toBe(started.session.id);
        db.close();
        db = new DexieDB();
        repository = new DexieWorkoutRepository(db);
        const recovered = await repository.findActive();
        expect(recovered?.exercises.map((exercise) => exercise.exerciseId)).toEqual(['fedb:Dumbbell_Bench_Press', 'curl']);
        expect(recovered?.exercises.map((exercise) => exercise.equipmentStationSnapshot)).toEqual(['bench', 'dumbbell']);
        expect(recovered?.session.currentSessionExerciseId).toBe(recovered?.exercises[0].id);
        expect(recovered?.sets).toHaveLength(6);
        expect(recovered?.sets.every((set) => set.restSeconds === 90 && set.targetRepsMin === 8 && set.targetLoadKg === 12)).toBe(true);
        expect(recovered?.session.plannedDurationSeconds).toBe(2400);
        expect(recovered?.session.selectionConstraints).toEqual({equipment:['dumbbell'], blockedExerciseIds:['excluded'], blockedTags:['floor']});
    });

    it('completes a set idempotently and advances position with one timestamp timer', async () => {
        const started = await repository.startSample('start');
        const set = started.sets[0];
        const input = {sessionId: started.session.id, setId: set.id, operationId: 'complete-1', actualLoadKg: 18, actualReps: 9, actualRir: 2};
        const completed = await repository.completeSet(input);
        const replay = await repository.completeSet(input);
        expect(replay.sets.filter((entry) => entry.status === 'completed')).toHaveLength(1);
        expect(replay.session.currentSetId).toBe(started.sets[1].id);
        expect(completed.timer?.endsAt).toBe('2026-08-06T18:01:15.000Z');
        expect(await db.restTimer.count()).toBe(1);
    });

    it('switches to the next incomplete set of another exercise without losing progress', async () => {
        const started = await repository.startSample('start-switch');
        const secondExercise = started.exercises[1];
        const switched = await repository.switchExercise(started.session.id, secondExercise.id);
        expect(switched.session.currentSessionExerciseId).toBe(secondExercise.id);
        expect(switched.session.currentSetId).toBe(switched.sets.find((entry) => entry.sessionExerciseId === secondExercise.id)?.id);
        expect(switched.sets.every((entry) => entry.status === 'planned')).toBe(true);
        expect(switched.exercises.find((entry) => entry.id === secondExercise.id)?.status).toBe('active');
        expect(switched.exercises[0].status).toBe('pending');
        const completed = await repository.completeSet({sessionId: switched.session.id, setId: switched.session.currentSetId, operationId: 'switch-complete', actualLoadKg: 12, actualReps: 10});
        expect(completed.session.currentSessionExerciseId).toBe(secondExercise.id);
        expect(completed.sets.find((entry) => entry.id === completed.session.currentSetId)?.sequenceIndex).toBe(1);
    });

    it('replaces an unstarted exercise transactionally while preserving its original identity and set plan', async () => {
        const started = await repository.startSample('replace-start');
        const current = started.exercises[0];
        const replacement = {sessionId: started.session.id, sessionExerciseId: current.id, operationId: 'replace-operation', replacementExerciseId: 'fedb:Leg_Press', replacementExerciseName: 'Leg Press', alternativeExerciseIds: ['fedb:Hack_Squat'], reason: 'equipment-unavailable' as const};
        const replaced = await repository.replaceExercise(replacement);
        const replay = await repository.replaceExercise(replacement);
        expect(replaced.exercises[0]).toMatchObject({exerciseId: 'fedb:Leg_Press', exerciseNameSnapshot: 'Leg Press', originalExerciseIdSnapshot: current.exerciseId, originalExerciseNameSnapshot: current.exerciseNameSnapshot, substitutionReason: 'equipment-unavailable'});
        expect(replaced.sets.filter((entry) => entry.sessionExerciseId === current.id)).toHaveLength(3);
        expect(replaced.sets.filter((entry) => entry.sessionExerciseId === current.id).every((entry) => entry.targetLoadKg === 0 && entry.status === 'planned')).toBe(true);
        expect(replay.exercises[0]).toEqual(replaced.exercises[0]);
        expect(await db.workoutOperation.where('kind').equals('replace-exercise').count()).toBe(1);
    });

    it('trades one untouched future working set for an extra current set idempotently', async () => {
        const started = await repository.startProgramDay({name: 'Flexible session', plannedDurationSeconds: 2700, exercises: [
            {exerciseId: 'curl', exerciseName: 'Curl', prescriptionSnapshot: '3 × 8–12 · rest 90 s', workingSets: 3, repsMin: 8, repsMax: 12, targetLoadKg: 12, targetRir: 2, restSeconds: 90},
            {exerciseId: 'extension', exerciseName: 'Extension', prescriptionSnapshot: '3 × 8–12 · rest 90 s', workingSets: 3, repsMin: 8, repsMax: 12, targetLoadKg: 10, targetRir: 2, restSeconds: 90},
            {exerciseId: 'hammer', exerciseName: 'Hammer Curl', prescriptionSnapshot: '2 × 10–15 · rest 60 s', workingSets: 2, repsMin: 10, repsMax: 15, targetLoadKg: 10, targetRir: 2, restSeconds: 60},
        ]}, 'flex-start');
        const operation = {sessionId: started.session.id, currentSessionExerciseId: started.exercises[0].id, operationId: 'trade-set'};

        const adjusted = await repository.adjustWorkingSets(operation);
        const replay = await repository.adjustWorkingSets(operation);

        expect(adjusted.snapshot.sets).toHaveLength(started.sets.length);
        expect(adjusted.snapshot.sets.filter((entry) => entry.sessionExerciseId === started.exercises[0].id)).toHaveLength(4);
        expect(adjusted.snapshot.sets.filter((entry) => entry.sessionExerciseId === started.exercises[1].id)).toHaveLength(2);
        expect(adjusted.snapshot.session.plannedDurationSeconds).toBe(2700);
        expect(adjusted).toMatchObject({addedExerciseName: 'Curl', reducedExerciseName: 'Extension'});
        expect(replay.snapshot.sets).toHaveLength(started.sets.length);
        expect(await db.workoutOperation.where('kind').equals('adjust-sets').count()).toBe(1);
    });

    it('removes an unstarted current set and redistributes its time without changing completed work', async () => {
        let snapshot = await repository.startSample('remove-start');
        snapshot = await repository.completeSet({sessionId: snapshot.session.id, setId: snapshot.session.currentSetId, operationId: 'remove-complete', actualLoadKg: 16, actualReps: 8});
        const completed = snapshot.sets.find(set => set.status === 'completed')!;
        const input = {sessionId: snapshot.session.id, currentSessionExerciseId: snapshot.exercises[0].id, operationId: 'remove-trade', delta: -1 as const};
        const removed = await repository.adjustWorkingSets(input);
        expect(removed.snapshot.sets.filter(set => set.sessionExerciseId === snapshot.exercises[0].id)).toHaveLength(2);
        expect(removed.snapshot.sets.find(set => set.id === completed.id)).toEqual(completed);
        expect(removed.snapshot.sets.some(set => set.id === removed.snapshot.session.currentSetId)).toBe(true);
        expect((await repository.adjustWorkingSets(input)).snapshot.sets).toEqual(removed.snapshot.sets);
    });

    it('refuses a set trade when no untouched exercise can remain at two working sets', async () => {
        const started = await repository.startProgramDay({name: 'Short session', exercises: [
            {exerciseId: 'curl', exerciseName: 'Curl', prescriptionSnapshot: '2 × 10', workingSets: 2, repsMin: 10, repsMax: 10, targetLoadKg: 12, targetRir: 2, restSeconds: 60},
            {exerciseId: 'extension', exerciseName: 'Extension', prescriptionSnapshot: '2 × 10', workingSets: 2, repsMin: 10, repsMax: 10, targetLoadKg: 10, targetRir: 2, restSeconds: 60},
        ]}, 'short-start');
        await expect(repository.adjustWorkingSets({sessionId: started.session.id, currentSessionExerciseId: started.exercises[0].id, operationId: 'unsafe-trade'})).rejects.toMatchObject({code: 'DB_INVARIANT_VIOLATION'});
        expect((await repository.get(started.session.id))?.sets).toHaveLength(4);
    });

    it('reassigns a removed set within the time budget but adds no work when overdue', async () => {
        const snapshot = await repository.startProgramDay({name:'Budget',plannedDurationSeconds:2400,exercises:[
            {exerciseId:'curl',exerciseName:'Curl',prescriptionSnapshot:'3 × 10',workingSets:3,repsMin:10,repsMax:10,targetLoadKg:0,targetRir:2,restSeconds:90},
            {exerciseId:'extension',exerciseName:'Extension',prescriptionSnapshot:'3 × 10',workingSets:3,repsMin:10,repsMax:10,targetLoadKg:0,targetRir:2,restSeconds:90},
        ]},'budget-start');
        const changed = await repository.adjustWorkingSets({sessionId:snapshot.session.id,currentSessionExerciseId:snapshot.exercises[0].id,delta:-1,operationId:'budget-remove'});
        expect(changed.addedExerciseName).toBe('Extension');
        expect(changed.snapshot.sets).toHaveLength(6);
        expect(changed.snapshot.sets.filter(set => set.sessionExerciseId === snapshot.exercises[0].id)).toHaveLength(2);
        nowMs += 2400_000;
        const overdue = await repository.adjustWorkingSets({sessionId:snapshot.session.id,currentSessionExerciseId:snapshot.exercises[0].id,delta:-1,operationId:'overdue-remove'});
        expect(overdue.addedExerciseName).toBeUndefined();
        expect(overdue.snapshot.sets).toHaveLength(5);
        expect(overdue.snapshot.session.plannedDurationSeconds).toBe(2400);
        await expect(repository.adjustWorkingSets({sessionId:snapshot.session.id,currentSessionExerciseId:snapshot.exercises[0].id,delta:-1,operationId:'last-remove'})).rejects.toMatchObject({code:'DB_INVARIANT_VIOLATION'});
    });

    it('moves the active position when the only unstarted current set is removed', async () => {
        let snapshot = await repository.startSample('remove-position');
        for (let index=0;index<2;index++) snapshot = await repository.completeSet({sessionId:snapshot.session.id,setId:snapshot.session.currentSetId,operationId:`position-${index}`,actualLoadKg:16,actualReps:8});
        const removedId=snapshot.session.currentSetId;
        const changed=await repository.adjustWorkingSets({sessionId:snapshot.session.id,currentSessionExerciseId:snapshot.exercises[0].id,delta:-1,operationId:'position-remove'});
        expect(changed.snapshot.sets.some(set => set.id === removedId)).toBe(false);
        expect(changed.snapshot.session.currentSessionExerciseId).toBe(snapshot.exercises[1].id);
        expect(changed.snapshot.exercises[0].status).toBe('completed');
        expect(changed.snapshot.sets.filter(set => set.status === 'completed')).toHaveLength(2);
        expect(changed.snapshot.timer?.performedSetId).toBe(snapshot.timer?.performedSetId);
    });

    it('does not redistribute a removed set to a more expensive exercise beyond the target', async () => {
        const snapshot = await repository.startProgramDay({name:'Different recovery costs',plannedDurationSeconds:700,exercises:[
            {exerciseId:'curl',exerciseName:'Curl',prescriptionSnapshot:'3 × 10',workingSets:3,repsMin:10,repsMax:10,targetLoadKg:0,targetRir:2,restSeconds:30},
            {exerciseId:'extension',exerciseName:'Extension',prescriptionSnapshot:'3 × 10',workingSets:3,repsMin:10,repsMax:10,targetLoadKg:0,targetRir:2,restSeconds:120},
        ]},'different-cost-start');
        const changed = await repository.adjustWorkingSets({sessionId:snapshot.session.id,currentSessionExerciseId:snapshot.exercises[0].id,delta:-1,operationId:'different-cost-remove'});
        expect(changed.addedExerciseName).toBeUndefined();
        expect(changed.snapshot.sets).toHaveLength(5);
        expect(changed.snapshot.sets.filter(set => set.sessionExerciseId === snapshot.exercises[1].id).every(set => set.restSeconds === 120)).toBe(true);
    });

    it('learns pace from completed sessions while excluding workout pauses and skipped recovery', async () => {
        const started=await repository.startProgramDay({name:'Timing',trainingContext:{zone:'arms',goal:'hypertrophy'},exercises:[{exerciseId:'curl',exerciseName:'Curl',prescriptionSnapshot:'4 × 10',workingSets:4,repsMin:10,repsMax:10,targetLoadKg:0,targetRir:2,restSeconds:60}]},'timing-start');
        let snapshot=started;
        nowMs+=40_000;
        snapshot=await repository.completeSet({sessionId:started.session.id,setId:snapshot.session.currentSetId,operationId:'timing-0',actualLoadKg:0,actualReps:10});
        for(let index=1;index<4;index++) {
            nowMs+=20_000;
            await repository.skipTimer(started.session.id);
            if(index===1) {await repository.pause(started.session.id);nowMs+=600_000;await repository.resume(started.session.id);}
            nowMs+=80_000;
            snapshot=await repository.completeSet({sessionId:started.session.id,setId:snapshot.session.currentSetId,operationId:`timing-${index}`,actualLoadKg:0,actualReps:10});
        }
        await repository.finish(started.session.id,'timing-finish');
        expect(await repository.exerciseTimingProfiles('hypertrophy')).toEqual([expect.objectContaining({exerciseId:'curl',sampleCount:3,meanSecondsPerSet:80})]);
        expect(await repository.exerciseTimingProfiles('strength')).toEqual([]);
    });

    it('refuses to rewrite an exercise after its first set has been logged', async () => {
        const started = await repository.startSample('replace-after-set-start');
        await repository.completeSet({sessionId: started.session.id, setId: started.sets[0].id, operationId: 'first-set', actualLoadKg: 16, actualReps: 8});
        await expect(repository.replaceExercise({sessionId: started.session.id, sessionExerciseId: started.exercises[0].id, operationId: 'unsafe-replace', replacementExerciseId: 'fedb:Leg_Press', replacementExerciseName: 'Leg Press', reason: 'equipment-unavailable'})).rejects.toMatchObject({code: 'DB_INVARIANT_VIOLATION'});
        const unchanged = await repository.get(started.session.id);
        expect(unchanged?.exercises[0].exerciseId).toBe(started.exercises[0].exerciseId);
        expect(unchanged?.sets.filter((entry) => entry.status === 'completed')).toHaveLength(1);
    });

    it('uses the latest completed working load on the next session', async () => {
        let snapshot = await repository.startSample('history-start');
        for (let index = 0; index < 3; index += 1) {
            const current = snapshot.sets.find((entry) => entry.id === snapshot.session.currentSetId)!;
            snapshot = await repository.completeSet({sessionId: snapshot.session.id, setId: current.id, operationId: `history-set-${index}`, actualLoadKg: 22, actualReps: 9});
        }
        await repository.finish(snapshot.session.id, 'history-finish');
        const next = await repository.startSample('history-next');
        expect(next.sets.filter((entry) => entry.sessionExerciseId === next.exercises[0].id).map((entry) => entry.targetLoadKg)).toEqual([22, 22, 22]);
        expect(await repository.exerciseHistory(next.exercises[0].exerciseId, next.session.id)).toMatchObject({suggestedLoadKg: 22, sets: expect.arrayContaining([expect.objectContaining({loadKg: 22, reps: 9})])});
    });

    it('adapts the suggested load when a generated session changes training goal', async () => {
        let hypertrophy = await repository.startProgramDay({
            name: 'Hypertrophy calibration',
            trainingContext: {zone: 'arms', goal: 'hypertrophy'},
            exercises: [{exerciseId: 'curl-goal', exerciseName: 'Curl', prescriptionSnapshot: '2 × 8–12', workingSets: 2, repsMin: 8, repsMax: 12, targetLoadKg: 12, targetRir: 2, restSeconds: 90}],
        }, 'goal-history-start');
        for (let index = 0; index < 2; index += 1) {
            const current = hypertrophy.sets.find((entry) => entry.id === hypertrophy.session.currentSetId)!;
            hypertrophy = await repository.completeSet({sessionId: hypertrophy.session.id, setId: current.id, operationId: `goal-history-set-${index}`, actualLoadKg: 12, actualReps: 10, actualRir: 2});
        }
        await repository.finish(hypertrophy.session.id, 'goal-history-finish');

        const strength = await repository.startProgramDay({
            name: 'Strength recommendation',
            trainingContext: {zone: 'arms', goal: 'strength'},
            exercises: [{exerciseId: 'curl-goal', exerciseName: 'Curl', prescriptionSnapshot: '2 × 4–6', workingSets: 2, repsMin: 4, repsMax: 6, targetLoadKg: 0, targetRir: 2, restSeconds: 180}],
        }, 'goal-strength-start');

        expect(strength.sets.map((entry) => entry.targetLoadKg)).toEqual([13.5, 13.5]);
        expect(await repository.exerciseHistoryList('curl-goal', strength.session.id)).toEqual([
            expect.objectContaining({sessionId: hypertrophy.session.id, sets: expect.arrayContaining([expect.objectContaining({kind: 'working', rir: 2})])}),
        ]);
    });

    it('saves an explicit default load and applies it to every remaining working set', async () => {
        const started = await repository.startSample('default-start');
        const updated = await repository.saveDefaultLoad(started.session.id, started.exercises[0].id, 24);
        expect(updated.sets.filter((entry) => entry.sessionExerciseId === started.exercises[0].id).map((entry) => entry.targetLoadKg)).toEqual([24, 24, 24]);
        await repository.finish(started.session.id, 'default-finish');
        const next = await repository.startSample('default-next');
        expect(next.sets.filter((entry) => entry.sessionExerciseId === next.exercises[0].id).map((entry) => entry.targetLoadKg)).toEqual([24, 24, 24]);
    });

    it('records exact actual repetitions and applies a saved repetition default only to remaining working sets', async () => {
        let snapshot = await repository.startSample('default-reps-start');
        const firstSet = snapshot.sets[0];
        snapshot = await repository.completeSet({sessionId: snapshot.session.id, setId: firstSet.id, operationId: 'actual-five', actualLoadKg: 16, actualReps: 5});
        snapshot = await repository.saveDefaultReps(snapshot.session.id, snapshot.exercises[0].id, 6);

        expect(snapshot.sets.find((entry) => entry.id === firstSet.id)).toMatchObject({status: 'completed', actualReps: 5, targetRepsMin: 8, targetRepsMax: 10});
        expect(snapshot.sets.filter((entry) => entry.sessionExerciseId === snapshot.exercises[0].id && entry.status !== 'completed').map((entry) => [entry.targetRepsMin, entry.targetRepsMax])).toEqual([[6, 6], [6, 6]]);

        await repository.finish(snapshot.session.id, 'default-reps-finish');
        const next = await repository.startSample('default-reps-next');
        expect(next.sets.filter((entry) => entry.sessionExerciseId === next.exercises[0].id).map((entry) => [entry.targetRepsMin, entry.targetRepsMax])).toEqual([[6, 6], [6, 6], [6, 6]]);
    });

    it('repairs a stale pointer to a completed set without losing progress', async () => {
        const started = await repository.startSample('start');
        const completed = await repository.completeSet({sessionId: started.session.id, setId: started.sets[0].id, operationId: 'complete', actualLoadKg: 16, actualReps: 10});
        await db.workoutSession.update(started.session.id, {currentSetId: started.sets[0].id, currentSessionExerciseId: started.exercises[0].id});

        const repaired = await repository.repairPosition(started.session.id);

        expect(repaired.session.currentSetId).toBe(completed.sets[1].id);
        expect(repaired.session.currentSessionExerciseId).toBe(started.exercises[0].id);
        expect(repaired.sets.filter((entry) => entry.status === 'completed')).toHaveLength(1);
        expect(repaired.sets.find((entry) => entry.id === repaired.session.currentSetId)?.status).toBe('planned');
    });

    it('rolls back all writes when set ownership validation fails', async () => {
        const started = await repository.startSample('start');
        await expect(repository.completeSet({sessionId: started.session.id, setId: 'missing', operationId: 'bad-complete', actualLoadKg: 1, actualReps: 1})).rejects.toBeInstanceOf(WorkoutDomainError);
        expect((await repository.get(started.session.id))?.sets.every((entry) => entry.status === 'planned')).toBe(true);
        expect(await db.workoutOperation.get('bad-complete')).toBeUndefined();
    });

    it('undoes only the latest completed set and restores the exact position', async () => {
        const started = await repository.startSample('start');
        await repository.completeSet({sessionId: started.session.id, setId: started.sets[0].id, operationId: 'complete', actualLoadKg: 16, actualReps: 10});
        const undone = await repository.undoSet(started.session.id, started.sets[0].id, 'undo');
        expect(undone.session.currentSetId).toBe(started.sets[0].id);
        expect(undone.sets[0].status).toBe('undone');
        expect(undone.timer).toBeUndefined();
    });

    it('reconciles pause/resume and timer adjustments from timestamps', async () => {
        const started = await repository.startSample('start');
        let snapshot = await repository.completeSet({sessionId: started.session.id, setId: started.sets[0].id, operationId: 'complete', actualLoadKg: 16, actualReps: 10});
        nowMs += 15_000;
        snapshot = await repository.pauseTimer(snapshot.session.id);
        expect(snapshot.timer?.remainingWhenPausedSeconds).toBe(60);
        snapshot = await repository.adjustTimer(snapshot.session.id, 15);
        expect(snapshot.timer?.remainingWhenPausedSeconds).toBe(75);
        nowMs += 30_000;
        snapshot = await repository.resumeTimer(snapshot.session.id);
        expect(snapshot.timer?.endsAt).toBe('2026-08-06T18:02:00.000Z');
    });

    it('persists a global session rest and applies it to future timers only', async () => {
        const started = await repository.startSample('start');
        let snapshot = await repository.completeSet({sessionId: started.session.id, setId: started.sets[0].id, operationId: 'complete-1', actualLoadKg: 16, actualReps: 10});
        expect(snapshot.timer?.endsAt).toBe('2026-08-06T18:01:15.000Z');

        snapshot = await repository.setRestOverride(snapshot.session.id, 180);
        expect(snapshot.session.restOverrideSeconds).toBe(180);
        expect(snapshot.timer?.endsAt).toBe('2026-08-06T18:01:15.000Z');

        snapshot = await repository.completeSet({sessionId: snapshot.session.id, setId: snapshot.session.currentSetId, operationId: 'complete-2', actualLoadKg: 16, actualReps: 10});
        expect(snapshot.timer?.endsAt).toBe('2026-08-06T18:03:00.000Z');
        expect((await repository.get(snapshot.session.id))?.session.restOverrideSeconds).toBe(180);
    });

    it('pauses and resumes the session and owned timer atomically', async () => {
        const started = await repository.startSample('start');
        let snapshot = await repository.completeSet({sessionId: started.session.id, setId: started.sets[0].id, operationId: 'complete', actualLoadKg: 16, actualReps: 10});
        nowMs += 5_000;
        snapshot = await repository.pause(snapshot.session.id);
        expect(snapshot.session.status).toBe('paused');
        expect(snapshot.timer?.status).toBe('paused');
        nowMs += 20_000;
        snapshot = await repository.resume(snapshot.session.id);
        expect(snapshot.session.status).toBe('active');
        expect(snapshot.timer?.status).toBe('running');
        expect(snapshot.session.pausedDurationSeconds).toBe(20);
    });

    it('finishes once and returns the same result on retry', async () => {
        const started = await repository.startSample('start');
        nowMs += 120_000;
        const finished = await repository.finish(started.session.id, 'finish');
        const replay = await repository.finish(started.session.id, 'finish');
        expect(replay.session.status).toBe('completed');
        expect(replay.session.endedAt).toBe(finished.session.endedAt);
        expect(replay.session.elapsedSeconds).toBe(120);
        expect(await repository.findActive()).toBeUndefined();
    });

    it('excludes an open pause when finishing the workout', async () => {
        const started = await repository.startSample('paused-finish-start');
        nowMs += 5 * 60_000;
        await repository.pause(started.session.id);
        nowMs += 20 * 60_000;
        const finished = await repository.finish(started.session.id, 'paused-finish');
        expect(finished.session.elapsedSeconds).toBe(5 * 60);
    });

    it('abandons a replaced workout without deleting its completed sets', async () => {
        const started = await repository.startSample('start');
        await repository.completeSet({sessionId: started.session.id, setId: started.sets[0].id, operationId: 'complete', actualLoadKg: 16, actualReps: 10});
        nowMs += 120_000;

        const abandoned = await repository.abandon(started.session.id, 'abandon');

        expect(abandoned.session.status).toBe('abandoned');
        expect(abandoned.session.elapsedSeconds).toBe(120);
        expect(abandoned.sets.filter((entry) => entry.status === 'completed')).toHaveLength(1);
        expect(abandoned.timer).toBeUndefined();
        expect(await repository.findActive()).toBeUndefined();
    });

    it('runs a superset round by round with warm-up and drop-set snapshots', async () => {
        const started = await repository.startProgramDay({name: 'Arms', exercises: [
            {exerciseId: 'curl', exerciseName: 'Curl', prescriptionSnapshot: 'advanced', workingSets: 2, repsMin: 8, repsMax: 12, targetLoadKg: 20, targetRir: 2, restSeconds: 75, groupId: 'arms', groupType: 'superset', groupSequenceIndex: 0, setScheme: 'drop', warmupSets: 1, dropSets: 1},
            {exerciseId: 'extension', exerciseName: 'Extension', prescriptionSnapshot: 'advanced', workingSets: 2, repsMin: 8, repsMax: 12, targetLoadKg: 16, targetRir: 2, restSeconds: 75, groupId: 'arms', groupType: 'superset', groupSequenceIndex: 1, setScheme: 'straight', warmupSets: 1},
        ]}, 'start-group');

        await repository.setRestOverride(started.session.id, 180);

        expect(started.sets.map((entry) => [entry.sessionExerciseId, entry.setKind])).toEqual([
            [started.exercises[0].id, 'warmup'], [started.exercises[1].id, 'warmup'],
            [started.exercises[0].id, 'working'], [started.exercises[1].id, 'working'],
            [started.exercises[0].id, 'working'], [started.exercises[1].id, 'working'],
            [started.exercises[0].id, 'drop'],
        ]);
        const afterCurl = await repository.completeSet({sessionId: started.session.id, setId: started.sets[0].id, operationId: 'curl-warmup', actualLoadKg: 12, actualReps: 10});
        expect(afterCurl.session.currentSetId).toBe(started.sets[1].id);
        expect(afterCurl.timer).toBeUndefined();
        const afterExtension = await repository.completeSet({sessionId: started.session.id, setId: started.sets[1].id, operationId: 'extension-warmup', actualLoadKg: 10, actualReps: 10});
        expect(afterExtension.session.currentSetId).toBe(started.sets[2].id);
        expect(afterExtension.timer?.endsAt).toBe('2026-08-06T18:03:00.000Z');
    });

    it('applies ramp and top/back-off load targets', async () => {
        const started = await repository.startProgramDay({name: 'Load schemes', exercises: [
            {exerciseId: 'ramp', exerciseName: 'Ramp', prescriptionSnapshot: 'ramp', workingSets: 4, repsMin: 5, repsMax: 8, targetLoadKg: 100, targetRir: 2, restSeconds: 90, setScheme: 'ramp'},
            {exerciseId: 'backoff', exerciseName: 'Top and back-off', prescriptionSnapshot: 'top-backoff', workingSets: 3, repsMin: 5, repsMax: 8, targetLoadKg: 100, targetRir: 2, restSeconds: 90, setScheme: 'top-backoff'},
        ]}, 'start-load-schemes');

        const rampSets = started.sets.filter((entry) => entry.sessionExerciseId === started.exercises[0].id);
        const backoffSets = started.sets.filter((entry) => entry.sessionExerciseId === started.exercises[1].id);
        expect(rampSets.map((entry) => entry.targetLoadKg)).toEqual([70, 80, 90, 100]);
        expect(backoffSets.map((entry) => entry.targetLoadKg)).toEqual([100, 90, 90]);
    });

    const straight = (exerciseId: string, change: Partial<StartWorkoutInput['exercises'][number]> = {}) => ({exerciseId, exerciseName: exerciseId, prescriptionSnapshot: '3 × 8–12', workingSets: 3, repsMin: 8, repsMax: 12, targetLoadKg: 0, targetRir: 2, restSeconds: 60, ...change});

    it('carries the logged load to the remaining working sets of the same exercise, and nothing else', async () => {
        let snapshot = await repository.startProgramDay({name: 'Carry', exercises: [straight('curl', {warmupSets: 1, dropSets: 1, targetLoadKg: 20}), straight('press', {targetLoadKg: 30})]}, 'carry-start');
        const curl = snapshot.exercises[0].id;
        const loads = () => snapshot.sets.filter((entry) => entry.sessionExerciseId === curl).map((entry) => entry.targetLoadKg);
        const complete = async (operationId: string, actualLoadKg: number) => {
            snapshot = await repository.completeSet({sessionId: snapshot.session.id, setId: snapshot.session.currentSetId, operationId, actualLoadKg, actualReps: 5});
        };

        await complete('warmup', 7);
        expect(loads()).toEqual([12, 20, 20, 20, 16]);
        await complete('working', 24);
        expect(loads()).toEqual([12, 20, 24, 24, 16]);
        expect(snapshot.sets.every((entry) => entry.targetRepsMin === 8 && entry.targetRepsMax === 12)).toBe(true);
        expect(snapshot.sets.filter((entry) => entry.sessionExerciseId !== curl).map((entry) => entry.targetLoadKg)).toEqual([30, 30, 30]);
        await complete('working-2', 24);
        await complete('working-3', 26);
        await complete('drop', 9);
        expect(loads()).toEqual([12, 20, 24, 24, 16]);
        expect(await db.appMeta.get(DEFAULT_EXERCISE_LOADS_META_KEY)).toBeUndefined();
    });

    it.each([
        ['top-backoff' as const, [50, 45, 45], 60, [50, 54, 54]],
        ['ramp' as const, [35, 42.5, 50], 40, [35, 48.5, 57]],
    ])('keeps the planned difference between the sets of a %s exercise', async (setScheme, planned, actualLoadKg, expected) => {
        let snapshot = await repository.startProgramDay({name: 'Scheme', exercises: [straight('squat', {setScheme, targetLoadKg: 50})]}, 'scheme-start');
        expect(snapshot.sets.map((entry) => entry.targetLoadKg)).toEqual(planned);
        snapshot = await repository.completeSet({sessionId: snapshot.session.id, setId: snapshot.session.currentSetId, operationId: 'scheme-1', actualLoadKg, actualReps: 5});
        expect(snapshot.sets.map((entry) => entry.targetLoadKg)).toEqual(expected);
    });

    const programSession = async () => {
        const programs = new ProgramRepository(db);
        const program = await programs.create({name: 'Two days', weeklyFrequency: 2, defaultDurationMinutes: 40});
        await programs.addExercise({dayId: program.days[0].id, exerciseId: 'curl', exerciseName: 'Curl', movementPattern: 'pull', primaryMuscles: ['biceps'], defaultRestSeconds: 60, defaultReps: {min: 8, max: 12}});
        const day = (await programs.get(program.id))!.days[0];
        const started = await repository.startProgramDay(programDayWorkoutInput(program.name, day), 'day-start');
        return {program, started, prescriptions: await db.exercisePrescription.toArray()};
    };

    it('keeps a program on its day, without proposals, when no set was completed', async () => {
        const {program, started} = await programSession();
        const finished = await repository.finish(started.session.id, 'empty-finish');
        expect(finished.session.status).toBe('completed');
        expect((await db.trainingProgram.get(program.id))?.currentDayIndex).toBe(0);
        expect(await db.progressionProposal.count()).toBe(0);
    });

    it('advances the program once a set is completed, without rewriting its prescription', async () => {
        const {program, started, prescriptions} = await programSession();
        const completed = await repository.completeSet({sessionId: started.session.id, setId: started.session.currentSetId, operationId: 'one', actualLoadKg: 14, actualReps: 9});
        expect(completed.sets.slice(1).every((entry) => entry.targetLoadKg === 14)).toBe(true);
        expect(await db.exercisePrescription.toArray()).toEqual(prescriptions);
        await repository.finish(started.session.id, 'one-finish');
        expect((await db.trainingProgram.get(program.id))?.currentDayIndex).toBe(1);
        expect(await db.progressionProposal.count()).toBe(1);
    });

    it('starts no rest after the last set of the session', async () => {
        let snapshot = await repository.startProgramDay({name: 'Two sets', exercises: [straight('curl', {workingSets: 2})]}, 'last-start');
        const complete = async (operationId: string) => {
            snapshot = await repository.completeSet({sessionId: snapshot.session.id, setId: snapshot.session.currentSetId, operationId, actualLoadKg: 10, actualReps: 10});
        };
        await complete('first');
        expect(snapshot.timer).toBeDefined();
        await complete('last');
        expect(snapshot.timer).toBeUndefined();
        expect((await db.restTimer.toArray()).filter((timer) => timer.status === 'running')).toHaveLength(0);
    });

    it('rejects malformed workout snapshots without creating a partial session', async () => {
        await expect(repository.startProgramDay({name: 'Invalid', exercises: [
            {exerciseId: 'curl', exerciseName: 'Curl', prescriptionSnapshot: 'invalid', workingSets: 0, repsMin: 8, repsMax: 12, targetLoadKg: 20, targetRir: 2, restSeconds: 60},
        ]}, 'invalid-start')).rejects.toBeInstanceOf(WorkoutDomainError);

        expect(await db.workoutSession.count()).toBe(0);
        expect(await db.workoutOperation.count()).toBe(0);
    });
});
