import {ActiveWorkoutSnapshot, AdjustWorkingSetsInput, CompleteSetInput, ExercisePerformanceSummary, ReplaceSessionExerciseInput, StartWorkoutInput, WorkoutSetAdjustmentResult} from './types';
import {ExerciseTimingProfile} from './timing';

export interface WorkoutRepository {
    findActive(): Promise<ActiveWorkoutSnapshot | undefined>;
    repairPosition(sessionId: string): Promise<ActiveWorkoutSnapshot>;
    startSample(operationId: string): Promise<ActiveWorkoutSnapshot>;
    startProgramDay(input: StartWorkoutInput, operationId: string): Promise<ActiveWorkoutSnapshot>;
    completeSet(input: CompleteSetInput): Promise<ActiveWorkoutSnapshot>;
    switchExercise(sessionId: string, sessionExerciseId: string): Promise<ActiveWorkoutSnapshot>;
    replaceExercise(input: ReplaceSessionExerciseInput): Promise<ActiveWorkoutSnapshot>;
    adjustWorkingSets(input: AdjustWorkingSetsInput): Promise<WorkoutSetAdjustmentResult>;
    exerciseTimingProfiles(goal?: string): Promise<ExerciseTimingProfile[]>;
    saveDefaultLoad(sessionId: string, sessionExerciseId: string, loadKg: number): Promise<ActiveWorkoutSnapshot>;
    saveDefaultReps(sessionId: string, sessionExerciseId: string, repetitions: number): Promise<ActiveWorkoutSnapshot>;
    exerciseHistory(exerciseId: string, excludeSessionId?: string): Promise<ExercisePerformanceSummary | undefined>;
    exerciseHistoryList(exerciseId: string, excludeSessionId?: string, limit?: number, programExerciseId?: string): Promise<ExercisePerformanceSummary[]>;
    undoSet(sessionId: string, setId: string, operationId: string): Promise<ActiveWorkoutSnapshot>;
    pause(sessionId: string): Promise<ActiveWorkoutSnapshot>;
    resume(sessionId: string): Promise<ActiveWorkoutSnapshot>;
    adjustTimer(sessionId: string, seconds: number): Promise<ActiveWorkoutSnapshot>;
    setRestOverride(sessionId: string, seconds: number | undefined): Promise<ActiveWorkoutSnapshot>;
    pauseTimer(sessionId: string): Promise<ActiveWorkoutSnapshot>;
    resumeTimer(sessionId: string): Promise<ActiveWorkoutSnapshot>;
    skipTimer(sessionId: string): Promise<ActiveWorkoutSnapshot>;
    abandon(sessionId: string, operationId: string): Promise<ActiveWorkoutSnapshot>;
    finish(sessionId: string, operationId: string): Promise<ActiveWorkoutSnapshot>;
    get(sessionId: string): Promise<ActiveWorkoutSnapshot | undefined>;
}
