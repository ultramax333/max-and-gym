export type WorkoutSessionStatus = 'active' | 'paused' | 'completed' | 'abandoned';
export type PerformedSetStatus = 'planned' | 'completed' | 'undone';
export type RestTimerStatus = 'running' | 'paused' | 'completed' | 'cancelled';
export type WorkoutSetKind = 'warmup' | 'working' | 'drop';

export interface WorkoutSessionRecord {
    id: string;
    creationOperationId: string;
    finishOperationId?: string;
    nameSnapshot: string;
    programId?: string;
    programDayId?: string;
    status: WorkoutSessionStatus;
    startedAt: string;
    endedAt?: string;
    pausedAt?: string;
    pausedDurationSeconds: number;
    elapsedSeconds?: number;
    plannedDurationSeconds?: number;
    restOverrideSeconds?: number;
    trainingContext?: {zone: string; goal: string};
    selectionConstraints?: import('../exerciseCatalog/selection').SelectionConstraints;
    currentSessionExerciseId: string;
    currentSetId: string;
    /** Instructions for the whole session (warm-up, safety rules). */
    notesSnapshot?: string;
    createdAt: string;
    updatedAt: string;
}

export interface StartWorkoutInput {
    name: string;
    plannedDurationSeconds?: number;
    restOverrideSeconds?: number;
    trainingContext?: {zone: string; goal: string};
    selectionConstraints?: import('../exerciseCatalog/selection').SelectionConstraints;
    programId?: string;
    programDayId?: string;
    notes?: string;
    exercises: Array<{
        exerciseId: string;
        exerciseName: string;
        prescriptionSnapshot: string;
        programExerciseId?: string;
        workingSets: number;
        repsMin: number;
        repsMax: number;
        targetLoadKg: number;
        targetRir: number;
        restSeconds: number;
        locked?: boolean;
        alternativeExerciseIds?: string[];
        equipmentTags?: string[];
        equipmentStation?: import('./equipmentStations').EquipmentStation;
        requiredEquipmentStations?: import('./equipmentStations').EquipmentStation[];
        groupId?: string;
        groupType?: 'single' | 'superset' | 'triset' | 'circuit';
        groupSequenceIndex?: number;
        setScheme?: 'straight' | 'top-backoff' | 'ramp' | 'drop' | 'timed' | 'circuit';
        warmupSets?: number;
        dropSets?: number;
        /** Timed hold: each set lasts this many seconds instead of counting repetitions. */
        holdSeconds?: number;
        notes?: string;
        /** Load comes only from this program's own history, never from saved defaults or other sessions. */
        programScopedLoad?: boolean;
    }>;
}

export interface SessionExerciseRecord {
    id: string;
    sessionId: string;
    exerciseId: string;
    exerciseNameSnapshot: string;
    originalExerciseIdSnapshot?: string;
    originalExerciseNameSnapshot?: string;
    substitutionReason?: 'equipment-unavailable' | 'user-choice';
    prescriptionSnapshot: string;
    programExerciseId?: string;
    lockedSnapshot: boolean;
    alternativeExerciseIdsSnapshot: string[];
    equipmentTagsSnapshot?: string[];
    equipmentStationSnapshot?: import('./equipmentStations').EquipmentStation;
    requiredEquipmentStationsSnapshot?: import('./equipmentStations').EquipmentStation[];
    groupIdSnapshot?: string;
    groupTypeSnapshot?: 'single' | 'superset' | 'triset' | 'circuit';
    groupSequenceIndexSnapshot?: number;
    setSchemeSnapshot?: 'straight' | 'top-backoff' | 'ramp' | 'drop' | 'timed' | 'circuit';
    notesSnapshot?: string;
    programScopedLoadSnapshot?: boolean;
    sequenceIndex: number;
    status: 'pending' | 'active' | 'completed' | 'skipped';
    createdAt: string;
    updatedAt: string;
}

export interface PerformedSetRecord {
    id: string;
    sessionId: string;
    sessionExerciseId: string;
    sequenceIndex: number;
    setKind?: WorkoutSetKind;
    status: PerformedSetStatus;
    targetRepsMin: number;
    targetRepsMax: number;
    actualReps?: number;
    /** Timed holds only; repetitions are then stored as 0 so volume and rep records ignore them. */
    targetSeconds?: number;
    actualSeconds?: number;
    targetLoadKg: number;
    actualLoadKg?: number;
    targetRir: number;
    actualRir?: number;
    restSeconds: number;
    completionOperationId?: string;
    undoOperationId?: string;
    completedAt?: string;
    /** Active session seconds, excluding workout pauses; optional for older history. */
    activeElapsedAtCompletionSeconds?: number;
    createdAt: string;
    updatedAt: string;
}

export interface RestTimerRecord {
    id: string;
    sessionId: string;
    performedSetId: string;
    startedAt: string;
    endsAt: string;
    pausedAt?: string;
    remainingWhenPausedSeconds?: number;
    status: RestTimerStatus;
    signalDeliveredAt?: string;
    durationSeconds?: number;
    activeElapsedAtStartSeconds?: number;
    activeElapsedAtStopSeconds?: number;
    createdAt: string;
    updatedAt: string;
}

export interface WorkoutOperationRecord {
    operationId: string;
    kind: 'start' | 'complete-set' | 'undo-set' | 'replace-exercise' | 'adjust-sets' | 'finish' | 'abandon';
    status: 'started' | 'committed' | 'failed';
    sessionId?: string;
    entityId?: string;
    startedAt: string;
    finishedAt?: string;
    safeErrorCode?: string;
}

export interface ActiveWorkoutSnapshot {
    session: WorkoutSessionRecord;
    exercises: SessionExerciseRecord[];
    sets: PerformedSetRecord[];
    timer?: RestTimerRecord;
}

export interface CompleteSetInput {
    sessionId: string;
    setId: string;
    operationId: string;
    actualLoadKg: number;
    actualReps: number;
    actualSeconds?: number;
    actualRir?: number;
}

export interface ReplaceSessionExerciseInput {
    sessionId: string;
    sessionExerciseId: string;
    operationId: string;
    replacementExerciseId: string;
    replacementExerciseName: string;
    replacementEquipmentTags?: string[];
    replacementRequiredEquipmentStations?: import('./equipmentStations').EquipmentStation[];
    replacementPrimaryEquipmentStation?: import('./equipmentStations').EquipmentStation;
    alternativeExerciseIds?: string[];
    reason: 'equipment-unavailable' | 'user-choice';
    /** Another exercise of the same saved plan, with its own prescription. Required in a program with its own loads. */
    planned?: StartWorkoutInput['exercises'][number];
}

export interface AdjustWorkingSetsInput {
    sessionId: string;
    currentSessionExerciseId: string;
    operationId: string;
    delta?: 1 | -1;
}

export interface WorkoutSetAdjustmentResult {
    snapshot: ActiveWorkoutSnapshot;
    addedExerciseName?: string;
    /** Missing when a set was added without taking one from another exercise. */
    reducedExerciseName?: string;
}

export interface ExercisePerformanceSummary {
    sessionId: string;
    sessionName: string;
    performedAt: string;
    suggestedLoadKg: number;
    sets: Array<{loadKg: number; reps: number; seconds?: number; rir?: number; kind?: WorkoutSetKind}>;
}
