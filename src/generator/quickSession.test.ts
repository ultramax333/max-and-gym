import {describe, expect, it} from 'vitest';
import reviewed from '../exerciseCatalog/reviewed-exercises.json';
import {CORE_FUNCTION_LABELS, coreFunctionFor} from '../exerciseCatalog/coreFunctions';
import {generateQuickSession, matchesQuickSessionZone, primaryEquipment, quickSessionDuration, quickSessionReplacementCandidates} from './quickSession';
import {normalizeGeneratorInput} from './deterministicGenerator';
import {GENERATOR_VERSION, GeneratorCandidate, GeneratorInput, PROGRAM_SEED_VERSION} from './types';

const candidates = reviewed as GeneratorCandidate[];
const input = (durationMinutes: GeneratorInput['durationMinutes']): GeneratorInput => ({
    frequency: 1,
    durationMinutes,
    goal: 'hypertrophy',
    equipment: ['barbell', 'dumbbell', 'cable', 'machine', 'body only', 'bands', 'kettlebells', 'other'],
    priorityMuscles: [],
    variation: 'moderate',
    blockedExerciseIds: [],
    blockedTags: [],
    favouriteExerciseIds: [],
    neverSuggestExerciseIds: [],
    stableExercises: [],
    coreMinutes: 10,
    lowBackComfortWarmup: true,
    seed: 'quick-session-test',
    generatorVersion: GENERATOR_VERSION,
    exerciseSeedVersion: 'reviewed-1',
    programSeedVersion: PROGRAM_SEED_VERSION,
});

describe('personal changeover time budgets', () => {
    const exercise = (exerciseId: string) => ({exerciseId, prescription: {workingSets: 3, repsMin: 8, repsMax: 12, restSeconds: 60}}) as unknown as Parameters<typeof quickSessionDuration>[0][number];
    it('counts a slow-to-reach exercise as longer, only for that exercise', () => {
        const exercises = [exercise('a'), exercise('b'), exercise('c')];
        const base = quickSessionDuration(exercises, 45);
        const learned = quickSessionDuration(exercises, 45, [{exerciseId: 'b', multiplier: 1, sampleCount: 0, meanSecondsPerSet: 0, changeoverSeconds: 330, changeoverSamples: 8}]);
        expect(learned.transitions - base.transitions).toBe(240);
        // The first exercise has no earlier exercise to move from.
        const first = quickSessionDuration(exercises, 45, [{exerciseId: 'a', multiplier: 1, sampleCount: 0, meanSecondsPerSet: 0, changeoverSeconds: 330, changeoverSamples: 8}]);
        expect(first.total).toBe(base.total);
    });
    it('keeps profiles that only hold a changeover when the generator input is normalised', () => {
        const normalized = normalizeGeneratorInput({...input(45), exerciseTimingProfiles: [
            {exerciseId: 'b', multiplier: 1, sampleCount: 0, meanSecondsPerSet: 0, changeoverSeconds: 120, changeoverSamples: 5},
            {exerciseId: 'c', multiplier: 1, sampleCount: 0, meanSecondsPerSet: 0, changeoverSeconds: 120, changeoverSamples: 2},
        ]});
        expect(normalized.exerciseTimingProfiles?.map(profile => profile.exerciseId)).toEqual(['b']);
    });
});

describe('personal pace time budgets', () => {
    it('generates less work for a slower observed pace while retaining selected recovery', () => {
        const base=generateQuickSession({...input(45),sessionRestSeconds:90},candidates,'arms');
        const profiles=candidates.map(candidate => ({exerciseId:candidate.id,multiplier:2.5,sampleCount:12,meanSecondsPerSet:100}));
        const slower=generateQuickSession({...input(45),sessionRestSeconds:90,exerciseTimingProfiles:profiles},candidates,'arms');
        expect(base.ok).toBe(true); expect(slower.ok).toBe(true);
        if(!base.ok || !slower.ok) return;
        const count=(result:typeof base)=>result.program.days[0].exercises.reduce((sum,entry)=>sum+entry.prescription.workingSets,0);
        expect(count(slower)).toBeLessThan(count(base));
        expect(slower.program.days[0].exercises.every(entry=>entry.prescription.restSeconds===90)).toBe(true);
        expect(slower.program.days[0].duration.total).toBeGreaterThanOrEqual(45*54);
        expect(slower.program.days[0].duration.total).toBeLessThanOrEqual(45*66);
        expect(generateQuickSession({...input(45),sessionRestSeconds:90,exerciseTimingProfiles:[...profiles].reverse()},candidates,'arms')).toEqual(slower);
    });
});

describe('quick session generator', () => {
    it.each([15,20,25,30] as const)('keeps lower-back %i-minute sessions short and primary-targeted', duration => {
        const result = generateQuickSession(input(duration), candidates, 'lower-back');
        expect(result.ok, JSON.stringify(result)).toBe(true);
        if (!result.ok) return;
        expect(result.program.days[0].exercises.every(e => e.primaryMuscles.includes('lower back'))).toBe(true);
        expect(result.program.days[0].duration.total).toBeGreaterThanOrEqual(duration * 60 * .9);
        expect(result.program.days[0].duration.total).toBeLessThanOrEqual(duration * 60 * 1.1);
        expect(result.program.days[0].exercises.every(e => e.exerciseId !== 'fedb:Superman')).toBe(true);
    });
    it('refuses to pad a longer lower-back session with unrelated exercises', () => {
        expect(generateQuickSession(input(45), candidates, 'lower-back')).toMatchObject({ok:false, code:'INVALID_INPUT'});
        const upper = generateQuickSession(input(45), candidates, 'upper-back');
        expect(upper.ok, JSON.stringify(upper)).toBe(true);
        if (upper.ok) expect(upper.program.days[0].exercises.every(e => e.primaryMuscles.some(m => ['middle back','lats','traps'].includes(m)))).toBe(true);
        const full = generateQuickSession(input(45), candidates, 'back');
        expect(full.ok).toBe(true);
    });
    it.each([15,30,45,60] as const)('keeps the reviewed back-extension bench visible in a %i-minute Full back session', duration => {
        for (let variation = 0; variation < 12; variation++) {
            const result = generateQuickSession({...input(duration), seed:`full-back-extension-${duration}-${variation}`}, candidates, 'back');
            expect(result.ok, `${duration}/${variation}: ${JSON.stringify(result)}`).toBe(true);
            if (!result.ok) continue;
            const extension = result.program.days[0].exercises.find(entry => entry.exerciseId === 'fedb:Hyperextensions_Back_Extensions');
            expect(extension).toBeDefined();
            expect(extension?.reasons.join(' ')).toContain('Back-extension bench coverage');
        }
    });
    it('respects equipment and Never Suggest instead of forcing the back-extension bench', () => {
        const noOtherEquipment = generateQuickSession({...input(45), equipment:['barbell','dumbbell','cable','machine','body only','bands','kettlebells']}, candidates, 'back');
        expect(noOtherEquipment.ok).toBe(true);
        if (noOtherEquipment.ok) expect(noOtherEquipment.program.days[0].exercises.map(entry => entry.exerciseId)).not.toContain('fedb:Hyperextensions_Back_Extensions');

        const blocked = candidates.map(entry => entry.id === 'fedb:Hyperextensions_Back_Extensions' ? {...entry, effectiveNeverSuggest:true} : entry);
        const excluded = generateQuickSession(input(45), blocked, 'back');
        expect(excluded.ok).toBe(true);
        if (excluded.ok) expect(excluded.program.days[0].exercises.map(entry => entry.exerciseId)).not.toContain('fedb:Hyperextensions_Back_Extensions');
    });
    it('uses spare Full back time for one of the least-covered primary back muscles', () => {
        const result = generateQuickSession({...input(60), seed:'full-back-balanced-extra-set'}, candidates, 'back');
        expect(result.ok, JSON.stringify(result)).toBe(true);
        if (!result.ok) return;
        expect(result.program.days[0].exercises.some(entry => entry.reasons.some(reason => reason.includes('least-covered back muscles')))).toBe(true);
    });
    it.each([15,20,25,30,35,40,45] as const)('builds an honest %i-minute mixed low-back session', duration => {
        const result = generateQuickSession(input(duration), candidates, 'lower-back-mixed');
        expect(result.ok, JSON.stringify(result)).toBe(true);
        if (!result.ok) return;
        const exercises = result.program.days[0].exercises;
        expect(exercises.some(entry => entry.primaryMuscles.includes('lower back'))).toBe(true);
        expect(exercises.some(entry => !entry.primaryMuscles.includes('lower back'))).toBe(true);
        expect(exercises.every(entry => matchesQuickSessionZone(candidates.find(candidate => candidate.id === entry.exerciseId)!, 'lower-back-mixed'))).toBe(true);
        expect(exercises.every(entry => !['fedb:Barbell_Squat','fedb:Cable_Deadlifts','fedb:Pull_Through'].includes(entry.exerciseId))).toBe(true);
        expect(exercises.filter(entry => ['fedb:Barbell_Deadlift', 'fedb:Romanian_Deadlift'].includes(entry.exerciseId))).toHaveLength(exercises.some(entry => ['fedb:Barbell_Deadlift', 'fedb:Romanian_Deadlift'].includes(entry.exerciseId)) ? 1 : 0);
        expect(exercises.filter(entry => ['fedb:Hyperextensions_Back_Extensions', 'fedb:Hyperextensions_With_No_Hyperextension_Bench', 'fedb:Weighted_Ball_Hyperextension'].includes(entry.exerciseId)).length).toBeLessThanOrEqual(1);
        expect(result.program.days[0].duration.total).toBeGreaterThanOrEqual(duration * 60 * .9);
        expect(result.program.days[0].duration.total).toBeLessThanOrEqual(duration * 60 * 1.1);
    });
    it.each([50,55,60] as const)('does not pad mixed lower back to %i minutes with repetitive hinges', duration => {
        expect(generateQuickSession(input(duration), candidates, 'lower-back-mixed')).toMatchObject({ok:false,code:'INVALID_INPUT'});
    });
    it('keeps 45-minute mixed variations inside the time and class constraints', () => {
        for (let variation = 0; variation < 32; variation++) {
            const result = generateQuickSession({...input(45), seed:`mixed-variation-${variation}`}, candidates, 'lower-back-mixed');
            expect(result.ok, `${variation}: ${JSON.stringify(result)}`).toBe(true);
            if (!result.ok) continue;
            expect(result.program.days[0].exercises.some(entry => entry.primaryMuscles.includes('lower back'))).toBe(true);
            expect(result.program.days[0].exercises.some(entry => !entry.primaryMuscles.includes('lower back'))).toBe(true);
            expect(result.program.days[0].duration.total).toBeGreaterThanOrEqual(45 * 60 * .9);
        }
    });
    it('fails closed when the mixed focus has no available direct lower-back anchor', () => {
        const secondaryOnly = candidates.filter(entry => !entry.primaryMuscles.includes('lower back'));
        expect(generateQuickSession(input(45), secondaryOnly, 'lower-back-mixed')).toMatchObject({ok:false,code:'NO_VALID_CANDIDATE'});
        const directOnly = candidates.filter(entry => !['fedb:Romanian_Deadlift', 'fedb:Kettlebell_One-Legged_Deadlift', 'fedb:Bent_Over_One-Arm_Long_Bar_Row'].includes(entry.id));
        expect(generateQuickSession(input(45), directOnly, 'lower-back-mixed')).toMatchObject({ok:false,code:'NO_VALID_CANDIDATE'});
        const blocked = {...input(30), blockedExerciseIds:['fedb:Romanian_Deadlift', 'fedb:Kettlebell_One-Legged_Deadlift', 'fedb:Bent_Over_One-Arm_Long_Bar_Row']};
        expect(generateQuickSession(blocked, candidates, 'lower-back-mixed')).toMatchObject({ok:false,code:'NO_VALID_CANDIDATE'});
        expect(generateQuickSession({...input(30), equipment:['cable']}, candidates, 'lower-back-mixed')).toMatchObject({ok:false,code:'NO_VALID_CANDIDATE'});
    });
    it.each([15, 20, 25, 30, 35, 40, 45, 50, 55, 60] as const)('generates a duration-coherent arms session in %i minutes', (duration) => {
        const result = generateQuickSession(input(duration), candidates, 'arms');
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.program.frequency).toBe(1);
        expect(result.program.durationMinutes).toBe(duration);
        expect(result.program.days).toHaveLength(1);
        const day = result.program.days[0];
        expect(day.duration.total).toBeGreaterThanOrEqual(duration * 60 * 0.9);
        expect(day.duration.total).toBeLessThanOrEqual(duration * 60 * 1.1);
        expect(day.warmup).toEqual([]);
        expect(day.conditioning.seconds).toBe(0);
        expect(day.duration.warmup).toBe(0);
        expect(day.duration.rest).toBeGreaterThan(0);
        if (duration === 50) expect(result.program.days[0].exercises.length).toBeGreaterThan(3);
        expect(result.program.days[0].exercises.every((exercise) => exercise.primaryMuscles.some((muscle) => ['biceps', 'triceps', 'forearms'].includes(muscle)))).toBe(true);
        expect(result.program.days[0].exercises.some((exercise) => exercise.primaryMuscles.includes('biceps'))).toBe(true);
        expect(result.program.days[0].exercises.some((exercise) => exercise.primaryMuscles.includes('triceps'))).toBe(true);
        expect(result.program.days[0].exercises.map((exercise) => exercise.exerciseName)).not.toContain('Barbell Lunge');
        expect(result.program.days[0].exercises.map((exercise) => exercise.exerciseName)).not.toContain('Barbell Bench Press - Medium Grip');
    });

    it('fails clearly when a zone has fewer than three eligible exercises', () => {
        const result = generateQuickSession(input(45), candidates.filter((candidate) => candidate.primaryMuscles.includes('biceps')).slice(0, 2), 'arms');
        expect(result).toMatchObject({ok: false, code: 'NO_VALID_CANDIDATE'});
    });

    it('keeps one variation reproducible while a different variation changes the session', () => {
        const first = generateQuickSession({...input(50), seed: 'session:variation-1'}, candidates, 'arms');
        const repeated = generateQuickSession({...input(50), seed: 'session:variation-1'}, candidates, 'arms');
        const next = generateQuickSession({...input(50), seed: 'session:variation-2'}, candidates, 'arms');
        expect(first).toEqual(repeated);
        expect(first.ok && next.ok).toBe(true);
        if (first.ok && next.ok) {
            expect(first.program.identityHash).not.toBe(next.program.identityHash);
            expect(first.program.days[0].exercises.map((exercise) => exercise.exerciseId)).not.toEqual(next.program.days[0].exercises.map((exercise) => exercise.exerciseId));
        }
    });

    it('includes the chosen global recovery when sizing the session', () => {
        const shortRest = generateQuickSession({...input(50), sessionRestSeconds: 60}, candidates, 'arms');
        const longRest = generateQuickSession({...input(50), sessionRestSeconds: 180}, candidates, 'arms');
        expect(shortRest.ok && longRest.ok).toBe(true);
        if (shortRest.ok && longRest.ok) {
            expect(longRest.program.days[0].exercises.length).toBeLessThan(shortRest.program.days[0].exercises.length);
            expect(longRest.program.days[0].exercises.every((exercise) => exercise.prescription.restSeconds === 180)).toBe(true);
            expect(longRest.program.sessionRestSeconds).toBe(180);
        }
    });

    it('uses distinct Strength, Hypertrophy and Endurance prescriptions while keeping the time budget coherent', () => {
        const strength = generateQuickSession({...input(45), goal: 'strength', sessionRestSeconds: 180}, candidates, 'arms');
        const hypertrophy = generateQuickSession({...input(45), goal: 'hypertrophy', sessionRestSeconds: 90}, candidates, 'arms');
        const endurance = generateQuickSession({...input(45), goal: 'endurance', sessionRestSeconds: 60}, candidates, 'arms');
        expect(strength.ok && hypertrophy.ok && endurance.ok).toBe(true);
        if (!strength.ok || !hypertrophy.ok || !endurance.ok) return;
        expect(strength.program.days[0].exercises.every((entry) => entry.prescription.repsMax <= 8 && entry.prescription.restSeconds === 180)).toBe(true);
        expect(hypertrophy.program.days[0].exercises.every((entry) => entry.prescription.repsMin >= 8 && entry.prescription.repsMax <= 15 && entry.prescription.restSeconds === 90)).toBe(true);
        expect(endurance.program.days[0].exercises.every((entry) => entry.prescription.repsMin >= 15 && entry.prescription.restSeconds === 60)).toBe(true);
        for (const result of [strength, hypertrophy, endurance]) {
            expect(result.program.days[0].duration.total).toBeGreaterThanOrEqual(45 * 60 * 0.9);
            expect(result.program.days[0].duration.total).toBeLessThanOrEqual(45 * 60 * 1.1);
        }
    });

    it('uses variable set counts and keeps equal equipment together', () => {
        const result = generateQuickSession({...input(50), seed: 'variable-sets-and-equipment'}, candidates, 'arms');
        expect(result.ok, JSON.stringify(result)).toBe(true);
        if (!result.ok) return;
        const sets = result.program.days[0].exercises.map((entry) => entry.prescription.workingSets);
        expect(new Set(sets).size).toBeGreaterThan(1);
        expect(sets.every((count) => count >= 2 && count <= 5)).toBe(true);
        const equipment = result.program.days[0].exercises.map((entry) => primaryEquipment(entry.equipmentTags));
        for (const group of new Set(equipment)) {
            const positions = equipment.map((entry, index) => entry === group ? index : -1).filter((index) => index >= 0);
            expect(Math.max(...positions) - Math.min(...positions) + 1).toBe(positions.length);
        }
    });

    it('uses a contextual rating to rank and slightly extend a liked exercise prescription', () => {
        const base = generateQuickSession({...input(45), seed: 'rating-context'}, candidates, 'arms');
        expect(base.ok).toBe(true);
        if (!base.ok) return;
        const liked = base.program.days[0].exercises[0].exerciseId;
        const rated = generateQuickSession({...input(45), seed: 'rating-context', contextualExerciseRatings: [{exerciseId: liked, rating: 5}]}, candidates, 'arms');
        expect(rated.ok).toBe(true);
        if (!rated.ok) return;
        const selected = rated.program.days[0].exercises.find((entry) => entry.exerciseId === liked);
        expect(selected).toBeDefined();
        expect(selected?.reasons.join(' ')).toContain('Rated 5/5');
        expect(selected?.prescription.repsMax).toBeGreaterThan(base.program.days[0].exercises.find((entry) => entry.exerciseId === liked)!.prescription.repsMax);
    });

    it('does not generate or offer bodyweight exercises when body only is unchecked', () => {
        const available = ['barbell', 'dumbbell', 'cable', 'machine', 'bands', 'kettlebells', 'other'];
        const generated = generateQuickSession({...input(45), equipment: available}, candidates, 'chest');
        expect(generated.ok).toBe(true);
        if (!generated.ok) return;
        expect(generated.program.days[0].exercises.every((entry) => {
            const candidate = candidates.find((item) => item.id === entry.exerciseId)!;
            return !candidate.equipmentTags.includes('body only');
        })).toBe(true);
        const options = quickSessionReplacementCandidates(candidates, 'chest', available, new Set(), {
            exerciseId: 'current', movementPattern: 'push', primaryMuscles: ['chest'], alternativeExerciseIds: [],
        }, 80);
        expect(options.some((entry) => entry.name === 'Pushups')).toBe(false);
        expect(options.every((entry) => !entry.equipmentTags.includes('body only'))).toBe(true);
    });

    it('rotates away from the previous session when the eligible pool is large enough', () => {
        const first = generateQuickSession({...input(45), seed: 'rotation-1'}, candidates, 'arms');
        expect(first.ok).toBe(true);
        if (!first.ok) return;
        const previousIds = first.program.days[0].exercises.map((exercise) => exercise.exerciseId);
        const next = generateQuickSession({...input(45), seed: 'rotation-2', recentExerciseIds: previousIds}, candidates, 'arms');
        expect(next.ok).toBe(true);
        if (next.ok) {
            const overlap = next.program.days[0].exercises.map((exercise) => exercise.exerciseId).filter((id) => previousIds.includes(id));
            expect(overlap.length).toBeLessThan(previousIds.length);
            expect(next.program.explanation.normalizedInput.recentExerciseIds).toEqual([...previousIds].sort());
        }
    });

    it('deprioritizes personally flagged two-station exercises during peak hours', () => {
        const quietInput = {...input(30), seed: 'peak-access', gymContext: {gymId: 'tunnel' as const, occupancyLevel: 'quiet' as const, evaluatedAt: '2026-09-21T10:00:00.000Z'}};
        const quiet = generateQuickSession(quietInput, candidates, 'arms');
        expect(quiet.ok).toBe(true);
        if (!quiet.ok) return;
        const flaggedId = quiet.program.days[0].exercises[0].exerciseId;
        const quietScore = quiet.program.explanation.selections.find((entry) => entry.exerciseId === flaggedId)?.score;
        const flagged = candidates.map((entry) => entry.id === flaggedId ? {...entry, accessDifficulty: 'hard' as const, requiredStationCount: 2 as const} : entry);
        const busy = generateQuickSession({...quietInput, gymContext: {...quietInput.gymContext, occupancyLevel: 'busy'}}, flagged, 'arms');
        expect(busy.ok).toBe(true);
        if (!busy.ok) return;
        const busySelection = busy.program.explanation.selections.find((entry) => entry.exerciseId === flaggedId);
        expect(busySelection === undefined || (quietScore !== undefined && busySelection.score <= quietScore - 70)).toBe(true);
    });

    it('never offers a leg exercise as an arms-session replacement', () => {
        const current = {
            exerciseId: 'current',
            movementPattern: 'accessory',
            primaryMuscles: ['biceps'],
            alternativeExerciseIds: ['fedb:Barbell_Lunge'],
        };
        const options = quickSessionReplacementCandidates(candidates, 'arms', input(45).equipment, new Set(['current']), current);
        expect(options.length).toBeGreaterThan(0);
        expect(options.every((exercise) => exercise.primaryMuscles.some((muscle) => ['biceps', 'triceps', 'forearms'].includes(muscle)))).toBe(true);
        expect(options.map((exercise) => exercise.name)).not.toContain('Barbell Lunge');
    });

    it('keeps the glute pool focused while covering heavy, unilateral and abduction work', () => {
        const glutePool = candidates.filter((entry) => entry.generatorEligible && !entry.archived && matchesQuickSessionZone(entry, 'glutes'));
        const names = glutePool.map((entry) => entry.name);
        expect(names).toEqual(expect.arrayContaining(['Barbell Hip Thrust', 'Step-up with Knee Raise', 'Thigh Abductor', 'Monster Walk']));
        expect(names).not.toEqual(expect.arrayContaining(['Barbell Glute Bridge', 'Hip Lift with Band', 'Kneeling Squat', 'Leg Lift']));
        expect(names).toEqual(expect.arrayContaining(['Romanian Deadlift', 'Split Squat with Dumbbells', 'Dumbbell Rear Lunge', 'Kettlebell One-Legged Deadlift', 'Wide Stance Barbell Squat', 'Leg Press']));
        expect(glutePool).toHaveLength(16);

        const generated = generateQuickSession({...input(45), seed: 'glute-pool'}, candidates, 'glutes');
        expect(generated.ok).toBe(true);
        if (!generated.ok) return;
        expect(generated.program.days[0].exercises.every((exercise) => matchesQuickSessionZone(candidates.find((entry) => entry.id === exercise.exerciseId)!, 'glutes'))).toBe(true);
        expect(new Set(generated.program.days[0].exercises.map((exercise) => exercise.movementPattern)).size).toBeGreaterThanOrEqual(3);

        const hipThrust = candidates.find((entry) => entry.name === 'Barbell Hip Thrust')!;
        const options = quickSessionReplacementCandidates(candidates, 'glutes', input(45).equipment, new Set([hipThrust.id]), {exerciseId: hipThrust.id, movementPattern: hipThrust.movementPattern, primaryMuscles: hipThrust.primaryMuscles, alternativeExerciseIds: []}, 40);
        expect(options).toHaveLength(15);
        expect(options.every((exercise) => matchesQuickSessionZone(exercise, 'glutes'))).toBe(true);
    });

    it('excludes exercises marked Never Suggest from generation and replacements', () => {
        const blocked = candidates.find((entry) => entry.primaryMuscles.includes('biceps'))!;
        const marked = candidates.map((entry) => entry.id === blocked.id ? {...entry, effectiveNeverSuggest: true} : entry);
        const generated = generateQuickSession(input(45), marked, 'arms');
        expect(generated.ok).toBe(true);
        if (generated.ok) expect(generated.program.days[0].exercises.map((entry) => entry.exerciseId)).not.toContain(blocked.id);
        const options = quickSessionReplacementCandidates(marked, 'arms', input(45).equipment, new Set(), {exerciseId: 'current', movementPattern: 'accessory', primaryMuscles: ['biceps'], alternativeExerciseIds: [blocked.id]});
        expect(options.map((entry) => entry.id)).not.toContain(blocked.id);
    });

    it('never generates or offers catalogue-excluded exercises', () => {
        const excluded = candidates.filter((entry) => !entry.generatorEligible);
        expect(excluded).toHaveLength(30);
        let successfulGenerations = 0;
        for (const duration of [15, 30, 45, 60] as const) {
            for (const zone of ['full-body', 'upper-body', 'lower-body', 'chest', 'back', 'shoulders', 'arms', 'glutes', 'core'] as const) {
                for (let variation = 1; variation <= 5; variation += 1) {
                    const result = generateQuickSession({...input(duration), seed: `catalogue-cleanup:${zone}:${duration}:${variation}`}, candidates, zone);
                    if (result.ok) {
                        successfulGenerations += 1;
                        expect(result.program.days[0].exercises.every((entry) => !excluded.some((blocked) => blocked.id === entry.exerciseId))).toBe(true);
                    } else {
                        expect(['NO_VALID_CANDIDATE', 'VALIDATION_FAILED'], `${zone} ${duration} variation ${variation}`).toContain(result.code);
                    }
                }
            }
        }
        expect(successfulGenerations).toBeGreaterThan(100);
        const blocked = excluded.find((entry) => entry.id === 'fedb:Plank')!;
        const options = quickSessionReplacementCandidates(candidates, 'core', input(30).equipment, new Set(), {exerciseId: 'current', movementPattern: 'core', primaryMuscles: ['abdominals'], alternativeExerciseIds: [blocked.id]});
        expect(options.map((entry) => entry.id)).not.toContain(blocked.id);
    });
});

describe('core session abdominal functions', () => {
    const abdominalPool = candidates.filter((entry) => entry.generatorEligible && !entry.archived && entry.primaryMuscles.includes('abdominals'));
    const allEquipment = input(30).equipment;
    const functionsOf = (result: ReturnType<typeof generateQuickSession>) => {
        expect(result.ok, JSON.stringify(result)).toBe(true);
        return result.ok ? result.program.explanation.selections.map((entry) => coreFunctionFor(entry.exerciseId)) : [];
    };

    it('assigns an abdominal function to every eligible abdominal exercise', () => {
        expect(abdominalPool.length).toBeGreaterThanOrEqual(38);
        expect(abdominalPool.filter((entry) => !coreFunctionFor(entry.id)).map((entry) => entry.id)).toEqual([]);
        expect(new Set(abdominalPool.map((entry) => coreFunctionFor(entry.id))).size).toBe(5);
    });

    it.each([
        ['all equipment', allEquipment],
        ['body only', ['body only']],
    ])('covers at least three distinct functions in 20 and 30 minute Core sessions with %s', (_label, equipment) => {
        const availableFunctions = new Set(abdominalPool.filter((entry) => entry.equipmentTags.every((tag) => equipment.includes(tag))).map((entry) => coreFunctionFor(entry.id))).size;
        for (const duration of [20, 30] as const) {
            for (let variation = 0; variation < 12; variation += 1) {
                const result = generateQuickSession({...input(duration), equipment, seed: `core-functions:${duration}:${variation}`}, candidates, 'core');
                const functions = functionsOf(result);
                expect(new Set(functions).size, `${duration}/${variation}: ${functions.join(', ')}`).toBeGreaterThanOrEqual(3);
                // A function is repeated only after every available function has appeared.
                const firstRound = functions.slice(0, availableFunctions);
                expect(new Set(firstRound).size, `repeated too early: ${functions.join(', ')}`).toBe(firstRound.length);
            }
        }
    });

    it('explains which function each core exercise covers, on the Core zone only', () => {
        const core = generateQuickSession(input(30), candidates, 'core');
        expect(core.ok).toBe(true);
        if (core.ok) for (const exercise of core.program.days[0].exercises) expect(exercise.reasons.some((reason) => /^(Covers|Adds more) /.test(reason)), exercise.exerciseName).toBe(true);
        if (core.ok) expect(core.program.days[0].exercises[0].reasons).toContain(`Covers ${CORE_FUNCTION_LABELS[coreFunctionFor(core.program.days[0].exercises[0].exerciseId)!]}.`);
        const arms = generateQuickSession(input(30), candidates, 'arms');
        expect(arms.ok).toBe(true);
        if (arms.ok) expect(arms.program.days[0].exercises.flatMap((exercise) => exercise.reasons).some((reason) => reason.startsWith('Covers'))).toBe(false);
    });

    it('is deterministic and still respects equipment, exclusions and the time budget', () => {
        const base = {...input(30), equipment: ['body only'], seed: 'core-determinism'};
        const first = generateQuickSession(base, candidates, 'core');
        expect(generateQuickSession(base, candidates, 'core')).toEqual(first);
        expect(first.ok).toBe(true);
        if (!first.ok) return;
        expect(first.program.days[0].exercises.every((exercise) => exercise.equipmentTags.every((tag) => tag === 'body only'))).toBe(true);
        expect(first.program.days[0].duration.total).toBeGreaterThanOrEqual(30 * 60 * 0.9);
        expect(first.program.days[0].duration.total).toBeLessThanOrEqual(30 * 60 * 1.1);

        const blockedIds = abdominalPool.filter((entry) => ['flexion', 'rotation'].includes(coreFunctionFor(entry.id) ?? '')).map((entry) => entry.id);
        const restricted = generateQuickSession({...base, blockedExerciseIds: blockedIds}, candidates, 'core');
        expect(restricted.ok).toBe(true);
        if (restricted.ok) {
            const chosen = restricted.program.days[0].exercises.map((exercise) => exercise.exerciseId);
            expect(chosen.some((id) => blockedIds.includes(id))).toBe(false);
            expect(new Set(chosen.map((id) => coreFunctionFor(id))).size).toBeGreaterThanOrEqual(2);
        }
    });
});
