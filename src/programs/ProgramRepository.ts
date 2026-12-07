import {DexieDB} from '../db/db';
import {AddProgramExerciseInput, CreateProgramInput, ExerciseGroupType, ExercisePrescriptionRecord, ProgramDayDetail, ProgramDetail, ProgramExerciseDetail, ProgramExerciseRecord, ProgressionRuleRecord, TrainingProgramRecord} from './types';
import type {GeneratedProgram} from '../generator/types';
import type {ProgramTemplate} from './templates';
import type {LibraryExercise} from '../exerciseCatalog/types';

export class ProgramDomainError extends Error {
    constructor(public readonly code: 'PROGRAM_NOT_FOUND' | 'PROGRAM_INVALID_FREQUENCY' | 'PROGRAM_INVALID_GROUP' | 'PROGRAM_EMPTY_DAY' | 'PROGRAM_INVALID_PRESCRIPTION', message: string) {
        super(message);
        this.name = 'ProgramDomainError';
    }
}

interface ProgramClock { now: () => Date; id: () => string }
const defaultClock: ProgramClock = {now: () => new Date(), id: () => globalThis.crypto?.randomUUID?.() ?? `program-${Date.now()}-${Math.random().toString(16).slice(2)}`};

export class ProgramRepository {
    constructor(private readonly db: DexieDB, private readonly clock: ProgramClock = defaultClock) {}

    private iso(): string { return this.clock.now().toISOString(); }

    async list(): Promise<TrainingProgramRecord[]> {
        return (await this.db.trainingProgram.toArray()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    }

    async get(programId: string): Promise<ProgramDetail | undefined> {
        const program = await this.db.trainingProgram.get(programId);
        if (!program) return undefined;
        const days = await this.db.programDay.where('programId').equals(programId).sortBy('sequenceIndex');
        const detailedDays: ProgramDayDetail[] = [];
        for (const day of days) {
            const rows = await this.db.programExercise.where('programDayId').equals(day.id).sortBy('sequenceIndex');
            const exercises: ProgramExerciseDetail[] = [];
            for (const row of rows) {
                const [prescription, progressionRule] = await Promise.all([this.db.exercisePrescription.get(row.prescriptionId), this.db.progressionRule.get(row.progressionRuleId)]);
                if (prescription && progressionRule) exercises.push({...row, prescription, progressionRule});
            }
            detailedDays.push({...day, exercises});
        }
        return {...program, days: detailedDays};
    }

    async create(input: CreateProgramInput): Promise<ProgramDetail> {
        if (![1, 2, 3].includes(input.weeklyFrequency)) throw new ProgramDomainError('PROGRAM_INVALID_FREQUENCY', 'A program must contain one, two or three days.');
        const now = this.iso();
        const id = this.clock.id();
        const program: TrainingProgramRecord = {id, name: input.name.trim() || 'My program', description: '', source: 'manual', status: 'draft', weeklyFrequency: input.weeklyFrequency, defaultDurationMinutes: input.defaultDurationMinutes, currentDayIndex: 0, createdAt: now, updatedAt: now};
        const days = Array.from({length: input.weeklyFrequency}, (_, sequenceIndex) => ({id: this.clock.id(), programId: id, name: `Day ${String.fromCharCode(65 + sequenceIndex)}`, sequenceIndex, emphasis: 'Full body', targetDurationMinutes: input.defaultDurationMinutes, warmupSeconds: input.defaultDurationMinutes <= 30 ? 180 : input.defaultDurationMinutes <= 45 ? 300 : 420, conditioningSeconds: 0, notes: ''} as const));
        await this.db.transaction('rw', [this.db.trainingProgram, this.db.programDay], () => this.db.trainingProgram.add(program).then(() => this.db.programDay.bulkAdd(days)));
        return (await this.get(id))!;
    }

    /** Idempotent: the template id is the program id, so a second tap returns the existing copy untouched. */
    async addTemplate(template: ProgramTemplate, findExercise: (id: string) => Promise<LibraryExercise | undefined>): Promise<ProgramDetail> {
        if (await this.db.trainingProgram.get(template.id)) {
            await this.upgradeTemplate(template, findExercise);
            return (await this.get(template.id))!;
        }
        const found = await Promise.all(template.exercises.map(async (entry) => {
            const exercise = await findExercise(entry.exerciseId);
            if (!exercise) throw new ProgramDomainError('PROGRAM_NOT_FOUND', `Exercise missing from the library: ${entry.exerciseId}`);
            return exercise;
        }));
        const now = this.iso();
        const dayId = `${template.id}:day`;
        await this.db.transaction('rw', [this.db.trainingProgram, this.db.programDay, this.db.programExercise, this.db.exercisePrescription, this.db.progressionRule], async () => {
            if (await this.db.trainingProgram.get(template.id)) return;
            await this.db.trainingProgram.add({id: template.id, name: template.name, description: template.summary, source: 'manual', status: 'draft', weeklyFrequency: 1, defaultDurationMinutes: template.durationMinutes, currentDayIndex: 0, createdAt: now, updatedAt: now});
            await this.db.programDay.add({id: dayId, programId: template.id, name: template.dayName, sequenceIndex: 0, emphasis: template.emphasis, targetDurationMinutes: template.durationMinutes, warmupSeconds: template.warmupSeconds, conditioningSeconds: 0, notes: template.notes});
            for (const [index, entry] of template.exercises.entries()) {
                const exercise = found[index];
                const id = `${template.id}:${index}`;
                await this.db.exercisePrescription.add({id: `${id}:prescription`, workingSets: entry.sets, repsMin: entry.reps ?? 1, repsMax: entry.reps ?? 1, targetRir: entry.rir, restSeconds: entry.restSeconds, loadReferenceKg: 0, setScheme: entry.holdSeconds ? 'timed' : 'straight', holdSeconds: entry.holdSeconds, programScopedLoad: true});
                // Load increases follow how the joint feels, so the app never proposes them by itself.
                await this.db.progressionRule.add({id: `${id}:rule`, kind: 'manual', description: 'Change load or repetitions yourself, one at a time.', requiresApproval: true});
                await this.db.programExercise.add({id, programDayId: dayId, exerciseId: exercise.id, exerciseNameSnapshot: exercise.name, movementPatternSnapshot: exercise.movementPattern, primaryMusclesSnapshot: exercise.primaryMuscles, equipmentTagsSnapshot: exercise.equipmentTags, sequenceIndex: index, role: index < 2 ? 'primary' : 'secondary', groupType: 'single', groupSequenceIndex: 0, locked: true, alternativeExerciseIds: [], prescriptionId: `${id}:prescription`, progressionRuleId: `${id}:rule`, notes: entry.note});
            }
        });
        return (await this.get(template.id))!;
    }

    /** Updates what an earlier version saved. Anything the user changed since is left as it is. */
    async upgradeTemplate(template: ProgramTemplate, findExercise: (id: string) => Promise<LibraryExercise | undefined>): Promise<void> {
        const day = (await this.get(template.id))?.days[0];
        if (!day) return;
        for (const [index, entry] of template.exercises.entries()) {
            const row = day.exercises.find((candidate) => candidate.id === `${template.id}:${index}`);
            const versions = row ? entry.earlier?.filter((version) => version.exerciseId === row.exerciseId) : undefined;
            if (!row || !versions?.length) continue;
            const untouchedNote = versions.some((version) => version.note === row.notes);
            if (row.exerciseId === entry.exerciseId && !untouchedNote) continue;
            const exercise = await findExercise(entry.exerciseId);
            if (!exercise) continue;
            await this.db.programExercise.update(row.id, {exerciseId: exercise.id, exerciseNameSnapshot: exercise.name, equipmentTagsSnapshot: exercise.equipmentTags, ...(untouchedNote ? {notes: entry.note} : {})});
        }
        if (day.notes !== undefined && template.earlierNotes?.includes(day.notes)) await this.db.programDay.update(day.id, {notes: template.notes});
    }

    async createGenerated(generated: GeneratedProgram): Promise<ProgramDetail> {
        const created = await this.create({name: generated.name, weeklyFrequency: generated.frequency, defaultDurationMinutes: generated.durationMinutes});
        await this.db.trainingProgram.update(created.id, {source: 'generator', trainingContext: generated.sessionContext, generatorVersion: generated.generatorVersion, generatorSeed: generated.seed, generatorInputSnapshot: JSON.stringify(generated.explanation.normalizedInput), generatorExplanationSnapshot: JSON.stringify(generated.explanation), generatorProgramSnapshot: JSON.stringify(generated)});
        for (const [dayIndex, generatedDay] of generated.days.entries()) {
            const day = created.days[dayIndex];
            await this.updateDay(day.id, {name: generatedDay.name, emphasis: generatedDay.emphasis, warmupSeconds: generatedDay.duration.warmup, conditioningSeconds: generatedDay.duration.conditioning, notes: generatedDay.conditioning.name});
            for (const generatedExercise of generatedDay.exercises) {
                const added = await this.addExercise({dayId: day.id, exerciseId: generatedExercise.exerciseId, exerciseName: generatedExercise.exerciseName, movementPattern: generatedExercise.movementPattern, primaryMuscles: generatedExercise.primaryMuscles, equipmentTags: generatedExercise.equipmentTags, defaultRestSeconds: generatedExercise.prescription.restSeconds, defaultReps: {min: generatedExercise.prescription.repsMin, max: generatedExercise.prescription.repsMax}});
                const {id: ignoredPrescriptionId, ...prescription} = generatedExercise.prescription;
                void ignoredPrescriptionId;
                await this.updatePrescription(added.prescriptionId, prescription);
                const role = generatedExercise.role === 'accessory' ? 'accessory' : ['knee-dominant', 'hinge', 'horizontal-push', 'vertical-push'].includes(generatedExercise.role) ? 'primary' : 'secondary';
                await this.db.programExercise.update(added.id, {role, generatorRoleSnapshot: generatedExercise.role, locked: generatedExercise.locked, stableUntil: generatedExercise.stableUntil, alternativeExerciseIds: generatedExercise.alternativeExerciseIds});
            }
        }
        return (await this.get(created.id))!;
    }

    async applyRegeneratedAccessories(programId: string, generated: GeneratedProgram): Promise<ProgramDetail> {
        const current = await this.get(programId);
        if (!current || current.source !== 'generator') throw new ProgramDomainError('PROGRAM_NOT_FOUND', 'Generated program not found.');
        await this.db.transaction('rw', [this.db.trainingProgram, this.db.programExercise, this.db.exercisePrescription], async () => {
            for (const [dayIndex, day] of current.days.entries()) {
                const currentAccessories = day.exercises.filter((entry) => entry.generatorRoleSnapshot === 'accessory' && !entry.locked);
                const nextAccessories = generated.days[dayIndex].exercises.filter((entry) => entry.role === 'accessory' && !entry.locked);
                for (const [index, currentAccessory] of currentAccessories.entries()) {
                    const next = nextAccessories[index];
                    if (!next) continue;
                    await this.db.programExercise.update(currentAccessory.id, {exerciseId: next.exerciseId, exerciseNameSnapshot: next.exerciseName, movementPatternSnapshot: next.movementPattern, primaryMusclesSnapshot: next.primaryMuscles, equipmentTagsSnapshot: next.equipmentTags, alternativeExerciseIds: next.alternativeExerciseIds, generatorRoleSnapshot: next.role});
                    const {id: ignored, ...prescription} = next.prescription;
                    void ignored;
                    await this.db.exercisePrescription.update(currentAccessory.prescriptionId, prescription);
                }
            }
            await this.db.trainingProgram.update(programId, {generatorVersion: generated.generatorVersion, generatorSeed: generated.seed, generatorInputSnapshot: JSON.stringify(generated.explanation.normalizedInput), generatorExplanationSnapshot: JSON.stringify(generated.explanation), generatorProgramSnapshot: JSON.stringify(generated), updatedAt: this.iso()});
        });
        return (await this.get(programId))!;
    }

    async updateProgram(programId: string, change: Partial<Pick<TrainingProgramRecord, 'name' | 'description'>>): Promise<ProgramDetail> {
        if (!(await this.db.trainingProgram.update(programId, {...change, updatedAt: this.iso()}))) throw new ProgramDomainError('PROGRAM_NOT_FOUND', 'Program not found.');
        return (await this.get(programId))!;
    }

    async updateDay(dayId: string, change: Partial<Pick<ProgramDayDetail, 'name' | 'emphasis' | 'warmupSeconds' | 'conditioningSeconds' | 'notes'>>): Promise<void> {
        if (!(await this.db.programDay.update(dayId, change))) throw new ProgramDomainError('PROGRAM_NOT_FOUND', 'Program day not found.');
    }

    async addExercise(input: AddProgramExerciseInput): Promise<ProgramExerciseDetail> {
        const day = await this.db.programDay.get(input.dayId);
        if (!day) throw new ProgramDomainError('PROGRAM_NOT_FOUND', 'Program day not found.');
        const now = this.iso();
        const [id, prescriptionId, progressionRuleId] = [this.clock.id(), this.clock.id(), this.clock.id()];
        const count = await this.db.programExercise.where('programDayId').equals(day.id).count();
        const prescription: ExercisePrescriptionRecord = {id: prescriptionId, workingSets: 3, repsMin: input.defaultReps.min, repsMax: input.defaultReps.max, targetRir: 2, restSeconds: input.defaultRestSeconds, loadReferenceKg: 0};
        const progressionRule: ProgressionRuleRecord = {id: progressionRuleId, kind: 'double-progression', description: 'Increase the load after completing all sets within the rep range.', requiresApproval: true};
        const exercise: ProgramExerciseRecord = {id, programDayId: day.id, exerciseId: input.exerciseId, exerciseNameSnapshot: input.exerciseName, movementPatternSnapshot: input.movementPattern, primaryMusclesSnapshot: input.primaryMuscles, equipmentTagsSnapshot: input.equipmentTags, sequenceIndex: count, role: count < 2 ? 'primary' : 'secondary', groupType: 'single', groupSequenceIndex: 0, locked: false, alternativeExerciseIds: [], prescriptionId, progressionRuleId, notes: ''};
        await this.db.transaction('rw', [this.db.programExercise, this.db.exercisePrescription, this.db.progressionRule, this.db.trainingProgram], async () => {
            await this.db.exercisePrescription.add(prescription);
            await this.db.progressionRule.add(progressionRule);
            await this.db.programExercise.add(exercise);
            await this.db.trainingProgram.update(day.programId, {updatedAt: now});
        });
        return {...exercise, prescription, progressionRule};
    }

    async updateExercise(exerciseId: string, change: Partial<Pick<ProgramExerciseRecord, 'role' | 'locked' | 'stableUntil' | 'alternativeExerciseIds' | 'notes'>>): Promise<void> {
        if (!(await this.db.programExercise.update(exerciseId, change))) throw new ProgramDomainError('PROGRAM_NOT_FOUND', 'Program exercise not found.');
    }

    async updatePrescription(id: string, change: Partial<Omit<ExercisePrescriptionRecord, 'id'>>): Promise<void> {
        const current = await this.db.exercisePrescription.get(id);
        if (!current) throw new ProgramDomainError('PROGRAM_NOT_FOUND', 'Prescription not found.');
        const next = {...current, ...change};
        const validInteger = (value: number, minimum: number) => Number.isFinite(value) && Number.isInteger(value) && value >= minimum;
        if (!validInteger(next.workingSets, 1)
            || !validInteger(next.warmupSets ?? 0, 0)
            || !validInteger(next.dropSets ?? 0, 0)
            || !validInteger(next.repsMin, 1)
            || !validInteger(next.repsMax, next.repsMin)
            || !validInteger(next.restSeconds, 0)
            || (next.holdSeconds !== undefined && !validInteger(next.holdSeconds, 1))
            || !Number.isFinite(next.targetRir)
            || next.targetRir < 0
            || next.targetRir > 10
            || !Number.isFinite(next.loadReferenceKg)
            || next.loadReferenceKg < 0) {
            throw new ProgramDomainError('PROGRAM_INVALID_PRESCRIPTION', 'Sets, repetitions, rest, RIR and load must form a valid prescription.');
        }
        if (!(await this.db.exercisePrescription.update(id, change))) throw new ProgramDomainError('PROGRAM_NOT_FOUND', 'Prescription not found.');
    }

    async moveExercise(exerciseId: string, direction: -1 | 1): Promise<void> {
        const exercise = await this.db.programExercise.get(exerciseId);
        if (!exercise) throw new ProgramDomainError('PROGRAM_NOT_FOUND', 'Program exercise not found.');
        const rows = await this.db.programExercise.where('programDayId').equals(exercise.programDayId).sortBy('sequenceIndex');
        const nextIndex = exercise.sequenceIndex + direction;
        const swap = rows.find((entry) => entry.sequenceIndex === nextIndex);
        if (!swap) return;
        await this.db.transaction('rw', this.db.programExercise, async () => {
            await this.db.programExercise.update(exercise.id, {sequenceIndex: -1});
            await this.db.programExercise.update(swap.id, {sequenceIndex: exercise.sequenceIndex});
            await this.db.programExercise.update(exercise.id, {sequenceIndex: nextIndex});
        });
    }

    async removeExercise(exerciseId: string): Promise<void> {
        const exercise = await this.db.programExercise.get(exerciseId);
        if (!exercise) return;
        await this.db.transaction('rw', [this.db.programExercise, this.db.exercisePrescription, this.db.progressionRule], async () => {
            await this.db.programExercise.delete(exercise.id);
            await this.db.exercisePrescription.delete(exercise.prescriptionId);
            await this.db.progressionRule.delete(exercise.progressionRuleId);
            const remaining = await this.db.programExercise.where('programDayId').equals(exercise.programDayId).sortBy('sequenceIndex');
            await Promise.all(remaining.map((entry, index) => this.db.programExercise.update(entry.id, {sequenceIndex: index})));
        });
    }

    async groupExercises(dayId: string, exerciseIds: string[], groupType: ExerciseGroupType): Promise<void> {
        const rows = await this.db.programExercise.where('programDayId').equals(dayId).sortBy('sequenceIndex');
        const selected = rows.filter((entry) => exerciseIds.includes(entry.id));
        const expected = groupType === 'superset' ? 2 : groupType === 'triset' ? 3 : exerciseIds.length;
        const consecutive = selected.every((entry, index) => index === 0 || entry.sequenceIndex === selected[index - 1].sequenceIndex + 1);
        if (selected.length !== expected || (groupType !== 'single' && !consecutive)) throw new ProgramDomainError('PROGRAM_INVALID_GROUP', 'Only consecutive exercises can form the selected group.');
        const groupId = groupType === 'single' ? undefined : this.clock.id();
        await this.db.transaction('rw', this.db.programExercise, async () => Promise.all(selected.map((entry, index) => this.db.programExercise.update(entry.id, {groupId, groupType, groupSequenceIndex: index}))));
    }

    async activate(programId: string): Promise<ProgramDetail> {
        const program = await this.get(programId);
        if (!program) throw new ProgramDomainError('PROGRAM_NOT_FOUND', 'Program not found.');
        if (program.days.some((day) => !day.exercises.length)) throw new ProgramDomainError('PROGRAM_EMPTY_DAY', 'Every day needs at least one exercise before activation.');
        const now = this.iso();
        await this.db.transaction('rw', this.db.trainingProgram, async () => {
            await this.db.trainingProgram.where('status').equals('active').modify({status: 'draft', updatedAt: now});
            await this.db.trainingProgram.update(programId, {status: 'active', archivedAt: undefined, updatedAt: now});
        });
        return (await this.get(programId))!;
    }

    async archive(programId: string): Promise<void> {
        await this.db.trainingProgram.update(programId, {status: 'archived', archivedAt: this.iso(), updatedAt: this.iso()});
    }

    async duplicate(programId: string): Promise<ProgramDetail> {
        const source = await this.get(programId);
        if (!source) throw new ProgramDomainError('PROGRAM_NOT_FOUND', 'Program not found.');
        const copy = await this.create({name: `${source.name} — copie`, weeklyFrequency: source.weeklyFrequency, defaultDurationMinutes: source.defaultDurationMinutes});
        for (const [dayIndex, day] of source.days.entries()) {
            const targetDay = copy.days[dayIndex];
            const copiedBySourceId = new Map<string, string>();
            await this.db.programDay.update(targetDay.id, {name: day.name, emphasis: day.emphasis, notes: day.notes, warmupSeconds: day.warmupSeconds, conditioningSeconds: day.conditioningSeconds});
            for (const exercise of day.exercises) {
                const created = await this.addExercise({dayId: targetDay.id, exerciseId: exercise.exerciseId, exerciseName: exercise.exerciseNameSnapshot, movementPattern: exercise.movementPatternSnapshot, primaryMuscles: exercise.primaryMusclesSnapshot, defaultRestSeconds: exercise.prescription.restSeconds, defaultReps: {min: exercise.prescription.repsMin, max: exercise.prescription.repsMax}});
                const {id: ignoredPrescriptionId, ...prescriptionChange} = exercise.prescription;
                void ignoredPrescriptionId;
                await this.updatePrescription(created.prescriptionId, prescriptionChange);
                await this.updateExercise(created.id, {role: exercise.role, locked: exercise.locked, stableUntil: exercise.stableUntil, alternativeExerciseIds: [...exercise.alternativeExerciseIds], notes: exercise.notes});
                copiedBySourceId.set(exercise.id, created.id);
            }
            const groups = new Map(day.exercises.filter((entry) => entry.groupId).map((entry) => [entry.groupId!, entry.groupType]));
            for (const [groupId, groupType] of groups) {
                const copiedIds = day.exercises.filter((entry) => entry.groupId === groupId).map((entry) => copiedBySourceId.get(entry.id)).filter((id): id is string => Boolean(id));
                await this.groupExercises(targetDay.id, copiedIds, groupType);
            }
        }
        return (await this.get(copy.id))!;
    }

    async active(): Promise<ProgramDetail | undefined> {
        const record = await this.db.trainingProgram.where('status').equals('active').first();
        return record ? this.get(record.id) : undefined;
    }

    async importLegacyPlans(): Promise<number> {
        if (await this.db.trainingProgram.count()) return 0;
        const plans = await this.db.plan.toArray();
        let imported = 0;
        for (const plan of plans.filter((entry) => !entry.deleted && entry.workoutIds.length >= 2 && entry.workoutIds.length <= 3)) {
            const detail = await this.create({name: plan.name, weeklyFrequency: plan.workoutIds.length as 2 | 3, defaultDurationMinutes: 60});
            await this.db.trainingProgram.update(detail.id, {source: 'legacy'});
            const workouts = await this.db.workout.bulkGet(plan.workoutIds);
            await Promise.all(detail.days.map((day, index) => this.db.programDay.update(day.id, {name: workouts[index]?.name ?? day.name})));
            for (const [dayIndex, legacyWorkout] of workouts.entries()) {
                if (!legacyWorkout) continue;
                const legacyRows = await this.db.workoutExercise.bulkGet(legacyWorkout.workoutExerciseIds);
                for (const legacyRow of legacyRows) {
                    if (!legacyRow) continue;
                    const [legacyExercise, legacySets] = await Promise.all([this.db.exercise.get(legacyRow.exerciseId), this.db.exerciseSet.bulkGet(legacyRow.setIds)]);
                    if (!legacyExercise) continue;
                    const workingSets = legacySets.filter((entry) => entry && entry.initial !== false);
                    const reps = workingSets[0]?.reps ?? 8;
                    const created = await this.addExercise({dayId: detail.days[dayIndex].id, exerciseId: `legacy:${legacyExercise.id}`, exerciseName: legacyExercise.name, movementPattern: 'legacy', primaryMuscles: [], defaultRestSeconds: workingSets[0]?.rest ?? 90, defaultReps: {min: reps, max: reps}});
                    await this.updatePrescription(created.prescriptionId, {workingSets: Math.max(1, workingSets.length)});
                }
            }
            imported++;
        }
        return imported;
    }
}
