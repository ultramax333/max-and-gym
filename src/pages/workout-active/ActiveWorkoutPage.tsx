import {ExercisePhotos} from '../../components/ui/ExercisePhotos';
import {EquipmentEditorDialog} from '../../exerciseCatalog/EquipmentEditorDialog';
import {DisplayExerciseMedia} from '../../exerciseCatalog/displayMedia';
import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Alert, Box, Button, Chip, Collapse, Dialog, DialogActions, DialogContent, DialogTitle, Divider, IconButton, LinearProgress, MenuItem, Paper, Stack, TextField, Typography} from '@mui/material';
import {AddCircleOutline, RemoveCircleOutline, Close, ExpandMore, FitnessCenter, Flag, InfoOutlined, NotificationsActive, PlayArrow, Save, SkipNext, Star, StarBorder, SwapHoriz, Undo, Visibility} from '@mui/icons-material';
import {useNavigate} from 'react-router-dom';
import {useGoBack} from '../../components/useGoBack';
import Layout from '../../components/layout';
import {PrimaryButton, ScreenContainer, SecondaryButton, StatePanel} from '../../components/ui/UiPrimitives';
import {recordDiagnostic} from '../../diagnostics/service';
import {ActiveWorkoutSnapshot, ExercisePerformanceSummary, SessionExerciseRecord} from '../../workout/types';
import {useWorkoutService} from '../../workout/useWorkoutService';
import {LibraryExercise} from '../../exerciseCatalog/types';
import {ExerciseContextRatingRepository, ExerciseRatingContext} from '../../exerciseCatalog/ExerciseContextRatingRepository';
import {useExerciseCatalog} from '../../exerciseCatalog/useExerciseCatalog';
import {db} from '../../db/db';
import {resolveWorkoutExerciseMedia} from './workoutExerciseMedia';
import {getRestNotificationPermission, prepareRestTimerAudio, requestRestNotificationPermission, REST_TIMER_COMPLETE_EVENT, RestNotificationPermission} from '../../pwa/restTimerNotifications';
import {restAlarmGateway, RestAlarmCapabilities} from '../../native/restAlarmGateway';
import {elapsedSeconds, formatElapsedDuration} from '../../workout/elapsed';
import {ExerciseTimingProfile, remainingPlanSeconds} from '../../workout/timing';
import {parseNonNegativeDecimal, shouldInitializeNumericDraft} from './numericInput';
import {HoldTimer} from './HoldTimer';
import {remainingRestSeconds} from './restTimerDisplay';
import {CompleteSetAction, ExerciseRail, MetricStepper, RestAction, WorkoutActionBar, WorkoutNotice, WorkoutProgressHeader} from './ActiveWorkoutUi';
import {recommendExerciseLoad} from '../../workout/loadRecommendation';
import {EquipmentBadge, EquipmentBadges} from '../../components/ui/EquipmentBadge';
import {equipmentStation, EQUIPMENT_STATIONS} from '../../workout/equipmentStations';
import {QUICK_SESSION_ZONES} from '../../exerciseCatalog/selection';
import {PROGRAM_TEMPLATES, TEMPLATE_GOAL} from '../../programs/templates';
import {ProgramRepository} from '../../programs/ProgramRepository';
import {templateAlternatives, templateReplacementEntry} from '../../generator/templateSession';

const contextRatings = new ExerciseContextRatingRepository(db);
const programs = new ProgramRepository(db);

function focusLabel(zone: string): string {
    return QUICK_SESSION_ZONES.find(entry => entry.value === zone)?.label ?? PROGRAM_TEMPLATES.find(entry => entry.trainingZone === zone)?.areaLabel ?? zone.replaceAll('-', ' ');
}

function formatTimer(seconds: number): string {
    const safe = Math.max(0, seconds);
    return `${Math.floor(safe / 60).toString().padStart(2, '0')}:${(safe % 60).toString().padStart(2, '0')}`;
}

function shortInstruction(value: string): string {
    const firstSentence = value.match(/^.*?[.!?](?:\s|$)/)?.[0]?.trim();
    if (firstSentence && firstSentence.length <= 180) return firstSentence;
    return value.length <= 180 ? value : `${value.slice(0, 177).trimEnd()}…`;
}

function useRestSeconds(snapshot: ActiveWorkoutSnapshot | undefined): number {
    const [, setTick] = useState(Date.now());
    useEffect(() => {
        if (snapshot?.timer?.status !== 'running') return;
        setTick(Date.now());
        const interval = window.setInterval(() => setTick(Date.now()), 500);
        return () => window.clearInterval(interval);
    }, [snapshot?.timer?.endsAt, snapshot?.timer?.id, snapshot?.timer?.status]);
    return remainingRestSeconds(snapshot?.timer, Date.now());
}

function useWorkoutElapsedSeconds(snapshot: ActiveWorkoutSnapshot | undefined): number {
    const [tick, setTick] = useState(Date.now());
    useEffect(() => {
        if (!snapshot || (snapshot.session.status !== 'active' && snapshot.session.status !== 'paused')) return;
        const interval = window.setInterval(() => setTick(Date.now()), 1000);
        return () => window.clearInterval(interval);
    }, [snapshot]);
    return snapshot ? elapsedSeconds(snapshot.session, tick) : 0;
}

export function ActiveWorkoutPage() {
    const service = useWorkoutService();
    const catalog = useExerciseCatalog();
    const navigate = useNavigate();
    const goBack = useGoBack('/train');
    const [snapshot, setSnapshot] = useState<ActiveWorkoutSnapshot>();
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string>();
    const [finishOpen, setFinishOpen] = useState(false);
    const [loadInput, setLoadInput] = useState('0');
    const [repsInput, setRepsInput] = useState('0');
    const [rir, setRir] = useState(2);
    const [exerciseMedia, setExerciseMedia] = useState<DisplayExerciseMedia[]>([]);
    const [exerciseDetails, setExerciseDetails] = useState<LibraryExercise>();
    const [previousHistory, setPreviousHistory] = useState<ExercisePerformanceSummary[]>([]);
    const [notice, setNotice] = useState<{text: string; tone: 'info' | 'success'}>();
    const [instructionsOpen, setInstructionsOpen] = useState(false);
    const [planOpen, setPlanOpen] = useState(true);
    const [alternativesOpen, setAlternativesOpen] = useState(false);
    const [replacementOptions, setReplacementOptions] = useState<LibraryExercise[]>([]);
    const [exerciseRating, setExerciseRating] = useState<number>(0);
    const [previewExercise, setPreviewExercise] = useState<SessionExerciseRecord>();
    const [equipmentEdit, setEquipmentEdit] = useState<LibraryExercise>();
    const [equipmentNotice, setEquipmentNotice] = useState('');
    const [previewDetails, setPreviewDetails] = useState<LibraryExercise>();
    const [previewMedia, setPreviewMedia] = useState<DisplayExerciseMedia[]>([]);
    const [setAdjustmentOpen, setSetAdjustmentOpen] = useState(false);
    const [setAdjustmentDelta, setSetAdjustmentDelta] = useState<1 | -1>(1);
    const [timingProfiles, setTimingProfiles] = useState<ExerciseTimingProfile[]>([]);
    const previousExerciseId = useRef<string>();
    const pendingExerciseChangeNotice = useRef<string>();
    const initializedSetId = useRef<string>();
    // Bumped by every read and every user action: a read only applies if nothing else happened since it started.
    const snapshotRevision = useRef(0);
    const [notificationPermission, setNotificationPermission] = useState<RestNotificationPermission>(() => getRestNotificationPermission());
    const [nativeCapabilities, setNativeCapabilities] = useState<RestAlarmCapabilities>();
    const workoutElapsedSeconds = useWorkoutElapsedSeconds(snapshot);
    const restSeconds = useRestSeconds(snapshot);
    const timingSessionId = snapshot?.session.id;
    const timingGoal = snapshot?.session.trainingContext?.goal;

    useEffect(() => {
        let active = true;
        if (service && timingSessionId) void service.exerciseTimingProfiles(timingGoal).then(profiles => {
            if (active) setTimingProfiles(profiles);
        }).catch(() => {
            recordDiagnostic({level:'warning',subsystem:'WORKOUT',code:'WORKOUT_TIMING_HISTORY_UNAVAILABLE',safeMessage:'Exercise timing history is unavailable; using standard estimates.'});
        });
        return () => {active = false;};
    }, [service, timingSessionId, timingGoal]);

    const refreshNativeCapabilities = useCallback(async () => {
        if (restAlarmGateway.isNativeAndroid()) setNativeCapabilities(await restAlarmGateway.getCapabilities());
    }, []);

    useEffect(() => {
        void refreshNativeCapabilities();
        const refreshOnVisible = () => { if (document.visibilityState === 'visible') void refreshNativeCapabilities(); };
        document.addEventListener('visibilitychange', refreshOnVisible);
        return () => document.removeEventListener('visibilitychange', refreshOnVisible);
    }, [refreshNativeCapabilities]);

    // The loader is only for the first load: later reads update the screen in place, keeping scroll and typed values.
    const refresh = useCallback(async () => {
        if (!service) return;
        const revision = ++snapshotRevision.current;
        const latest = () => revision === snapshotRevision.current;
        try {
            const recovered = await service.recover();
            if (!latest()) return;
            setSnapshot(recovered);
            setError(undefined);
        } catch {
            if (latest()) setError('Automatic recovery failed. Open Diagnostics before trying again.');
        } finally {
            if (latest()) setLoading(false);
        }
    }, [service]);

    useEffect(() => { void refresh(); }, [refresh]);
    useEffect(() => {
        const handleTimerComplete = () => void refresh();
        window.addEventListener(REST_TIMER_COMPLETE_EVENT, handleTimerComplete);
        return () => window.removeEventListener(REST_TIMER_COMPLETE_EVENT, handleTimerComplete);
    }, [refresh]);
    useEffect(() => {
        const reconcile = () => { if (document.visibilityState === 'visible') void refresh(); };
        document.addEventListener('visibilitychange', reconcile);
        window.addEventListener('focus', reconcile);
        return () => {
            document.removeEventListener('visibilitychange', reconcile);
            window.removeEventListener('focus', reconcile);
        };
    }, [refresh]);
    useEffect(() => {
        if (!snapshot || snapshot.session.status !== 'active' || !('wakeLock' in navigator)) return;
        let released = false;
        let sentinel: {release: () => Promise<void>} | undefined;
        const request = async () => {
            try {
                const wakeLock = (navigator as Navigator & {wakeLock: {request: (type: 'screen') => Promise<{release: () => Promise<void>}>}}).wakeLock;
                sentinel = await wakeLock.request('screen');
                if (released) await sentinel.release();
            } catch {
                recordDiagnostic({level: 'warning', subsystem: 'TIMER', code: 'TIMER_SIGNAL_UNAVAILABLE', safeMessage: 'Screen wake lock was unavailable during workout.'});
            }
        };
        void request();
        return () => { released = true; void sentinel?.release().catch(() => undefined); };
    }, [snapshot]);

    const currentSet = snapshot?.sets.find((entry) => entry.id === snapshot.session.currentSetId && entry.status !== 'completed');
    const currentExercise = snapshot?.exercises.find((entry) => entry.id === (currentSet?.sessionExerciseId ?? snapshot.session.currentSessionExerciseId));
    const previousPerformance = previousHistory[0];
    const isHold = currentSet?.targetSeconds !== undefined;
    const programScoped = Boolean(currentExercise?.programScopedLoadSnapshot);
    // A ready-made plan can swap in its own other exercises; any other program with its own loads cannot swap.
    const planTemplate = programScoped ? PROGRAM_TEMPLATES.find(entry => entry.id === snapshot?.session.programId) : undefined;
    const supportsGoalLoadGuide = !isHold && !programScoped && ['strength', 'hypertrophy', 'endurance'].includes(snapshot?.session.trainingContext?.goal ?? '');
    const loadRecommendation = currentSet && supportsGoalLoadGuide ? recommendExerciseLoad({
        repsMin: currentSet.targetRepsMin,
        repsMax: currentSet.targetRepsMax,
        targetRir: currentSet.targetRir,
        history: previousHistory,
    }) : undefined;
    const completed = snapshot?.sets.filter((entry) => entry.status === 'completed') ?? [];
    const latestCompleted = [...completed].sort((a, b) => (b.completedAt ?? '').localeCompare(a.completedAt ?? ''))[0];
    const allSetsDone = Boolean(snapshot && snapshot.sets.every((entry) => entry.status === 'completed'));

    // Keyed on what is shown, not on the object: a new snapshot of the same exercise must not blank its details.
    const exerciseId = currentExercise?.exerciseId;
    const exerciseName = currentExercise?.exerciseNameSnapshot;
    const historyRowId = currentExercise?.programScopedLoadSnapshot ? currentExercise.programExerciseId : undefined;
    useEffect(() => {
        let cancelled = false;
        setExerciseMedia([]);
        setExerciseDetails(undefined);
        setPreviousHistory([]);
        if (!catalog || exerciseId === undefined || exerciseName === undefined) return () => { cancelled = true; };
        void Promise.all([
            resolveWorkoutExerciseMedia(catalog, exerciseId, exerciseName),
            catalog.get(exerciseId),
            service?.exerciseHistoryList(exerciseId, snapshot?.session.id, 3, historyRowId),
        ]).then(([media, details, history]) => {
            if (!cancelled) { setExerciseMedia(media); setExerciseDetails(details); setPreviousHistory(history ?? []); }
        }).catch(() => {
            if (!cancelled) setError('Could not load exercise details. Your saved workout is unchanged; reopen the session to retry.');
            recordDiagnostic({level: 'error', subsystem: 'MEDIA', code: 'CATALOG_READ_FAILED', safeMessage: 'Workout exercise lookup failed.'});
        });
        return () => { cancelled = true; };
    }, [catalog, exerciseId, exerciseName, historyRowId, service, snapshot?.session.id]);

    useEffect(() => {
        let active = true;
        const context = snapshot?.session.trainingContext as ExerciseRatingContext | undefined;
        if (!currentExercise || !context) { setExerciseRating(0); return () => { active = false; }; }
        void contextRatings.get(currentExercise.exerciseId, context).then((entry) => { if (active) setExerciseRating(entry?.rating ?? 0); });
        return () => { active = false; };
    }, [currentExercise, snapshot?.session.trainingContext]);

    useEffect(() => {
        if (!currentExercise || !snapshot) return;
        const previous = previousExerciseId.current;
        previousExerciseId.current = currentExercise.id;
        if (!previous || previous === currentExercise.id) return;
        const exerciseNumber = snapshot.exercises.findIndex((entry) => entry.id === currentExercise.id) + 1;
        const exerciseSets = snapshot.sets.filter((entry) => entry.sessionExerciseId === currentExercise.id);
        const nextSet = exerciseSets.find((entry) => entry.id === snapshot.session.currentSetId);
        setNotice({tone: 'info', text: pendingExerciseChangeNotice.current ?? `Exercise changed — now ${currentExercise.exerciseNameSnapshot} (exercise ${exerciseNumber}/${snapshot.exercises.length}, set ${(nextSet?.sequenceIndex ?? 0) + 1}/${exerciseSets.length}).`});
        pendingExerciseChangeNotice.current = undefined;
        setInstructionsOpen(false);
        document.querySelector('main')?.scrollTo({top: 0, behavior: 'smooth'});
    }, [currentExercise, snapshot]);

    useEffect(() => {
        if (!currentSet || !shouldInitializeNumericDraft(initializedSetId.current, currentSet.id)) return;
        initializedSetId.current = currentSet.id;
        setLoadInput(String(currentSet.targetLoadKg));
        setRepsInput(String(currentSet.targetSeconds ?? currentSet.targetRepsMin));
        setRir(currentSet.targetRir);
    }, [currentSet]);

    const track = async <T,>(action: () => Promise<T>): Promise<T> => {
        snapshotRevision.current += 1;
        try { return await action(); } finally { snapshotRevision.current += 1; }
    };
    const updateRest = (action: () => Promise<ActiveWorkoutSnapshot>) => { void track(action).then(setSnapshot); };

    const perform = async (action: () => Promise<ActiveWorkoutSnapshot>) => {
        setBusy(true);
        try {
            setSnapshot(await track(action));
            setError(undefined);
            return true;
        } catch {
            setError('The write was not committed. Nothing was lost; you can retry.');
            return false;
        } finally {
            setBusy(false);
        }
    };

    const start = async () => {
        if (service) await perform(() => service.start());
    };

    if (loading) return <Layout title="Active workout" hideNav><LinearProgress aria-label="Loading workout"/></Layout>;
    if (!snapshot) return <Layout title="Active workout" hideNav><ScreenContainer>{error && <Alert severity="error" action={<Button onClick={() => navigate('/diagnostics')}>Diagnostics</Button>}>{error}</Alert>}<StatePanel title="No active workout" description="Start the essential workout: two exercises and six sets, fully available offline." icon={<FitnessCenter/>} action={<PrimaryButton startIcon={<PlayArrow/>} onClick={() => void start()} disabled={busy}>Start</PrimaryButton>}/></ScreenContainer></Layout>;

    const load = parseNonNegativeDecimal(loadInput);
    const reps = parseNonNegativeDecimal(repsInput);
    const validReps = reps !== undefined && Number.isInteger(reps);
    const unfinishedExercises = snapshot.exercises.filter((exercise) => snapshot.sets.some((set) => set.sessionExerciseId === exercise.id && set.status !== 'completed'));
    const currentUnfinishedIndex = currentExercise ? unfinishedExercises.findIndex((exercise) => exercise.id === currentExercise.id) : -1;
    const canSwitchExercise = unfinishedExercises.length > 1 && currentUnfinishedIndex >= 0;
    const currentExerciseSets = currentExercise ? snapshot.sets.filter((entry) => entry.sessionExerciseId === currentExercise.id) : [];
    // A program with its own loads also has its own movement limits, so no automatic substitute is offered.
    const canReplaceCurrent = (!programScoped || Boolean(planTemplate)) && currentExerciseSets.every((entry) => entry.status !== 'completed' && !entry.completionOperationId && entry.actualLoadKg === undefined && entry.actualReps === undefined);
    const canTradeSet = programScoped || Boolean(currentExercise && snapshot.exercises.some((exercise) => exercise.id !== currentExercise.id && exercise.status === 'pending' && snapshot.sets.filter((set) => set.sessionExerciseId === exercise.id && (set.setKind ?? 'working') === 'working').length > 2));
    const workingSets = currentExerciseSets.filter(set => (set.setKind ?? 'working') === 'working');
    const canRemoveSet = !currentExercise?.groupIdSnapshot && workingSets.length > 1 && workingSets.some(set => set.status === 'planned' && !set.completionOperationId && !set.undoOperationId && set.actualReps === undefined && set.actualLoadKg === undefined);
    const remainingSeconds = remainingPlanSeconds(snapshot, timingProfiles, restSeconds, workoutElapsedSeconds);
    const projectedSeconds = workoutElapsedSeconds + remainingSeconds;
    const overTargetSeconds = snapshot.session.plannedDurationSeconds ? Math.max(0, projectedSeconds - snapshot.session.plannedDurationSeconds) : 0;
    const currentTiming = timingProfiles.find(profile => profile.exerciseId === currentExercise?.exerciseId && profile.sampleCount >= 3);

    const switchToExercise = (exercise: SessionExerciseRecord) => {
        if (service) void perform(() => service.switchExercise(snapshot.session.id, exercise.id));
    };
    const switchNeighborExercise = (direction: -1 | 1) => {
        if (!canSwitchExercise) return;
        const nextIndex = (currentUnfinishedIndex + direction + unfinishedExercises.length) % unfinishedExercises.length;
        switchToExercise(unfinishedExercises[nextIndex]);
    };
    const deferCurrentExercise = async () => {
        if (!service || !currentExercise || !canSwitchExercise) return;
        const nextIndex = (currentUnfinishedIndex + 1) % unfinishedExercises.length;
        const deferredName = currentExercise.exerciseNameSnapshot;
        const next = unfinishedExercises[nextIndex];
        pendingExerciseChangeNotice.current = `${deferredName} was moved to later. Now ${next.exerciseNameSnapshot}; all logged sets are unchanged.`;
        const saved = await perform(() => service.switchExercise(snapshot.session.id, next.id));
        if (!saved) pendingExerciseChangeNotice.current = undefined;
    };
    const planChoices = async () => {
        const saved = planTemplate && await programs.get(planTemplate.id);
        const options = planTemplate && saved ? templateAlternatives(planTemplate, saved, await catalog!.list(), snapshot.exercises.map(entry => entry.exerciseId), snapshot.session.selectionConstraints) : [];
        return {saved, options};
    };
    const openAlternatives = async () => {
        if (!catalog || !currentExercise || !exerciseDetails || !canReplaceCurrent) return;
        setBusy(true);
        try {
            const options = planTemplate ? (await planChoices()).options : await catalog.alternatives(exerciseDetails, {
                ...snapshot.session.selectionConstraints,
                zone: snapshot.session.trainingContext?.zone,
                selectedIds: snapshot.exercises.map(entry => entry.exerciseId),
                preferredIds: currentExercise.alternativeExerciseIdsSnapshot,
                limit: 40,
            });
            setReplacementOptions(options);
            setAlternativesOpen(true);
        } catch {
            recordDiagnostic({level: 'error', subsystem: 'GENERATOR', code: 'GENERATOR_NO_VALID_CANDIDATE', safeMessage: 'Workout alternatives could not be loaded.'});
            setError('Exercise alternatives could not be loaded. Your workout is unchanged.');
        } finally {
            setBusy(false);
        }
    };
    const replaceCurrentExercise = async (replacement: LibraryExercise) => {
        if (!service || !currentExercise || !catalog || !exerciseDetails) return;
        setBusy(true);
        try {
            if (planTemplate) {
                const {saved, options} = await planChoices();
                const choice = options.find(entry => entry.id === replacement.id);
                const planned = saved && choice && templateReplacementEntry(planTemplate, saved, choice.id, workingSets.length);
                if (!choice || !planned) {
                    setError('This alternative is no longer eligible. Reopen the alternatives to refresh the choices.');
                    setAlternativesOpen(false);
                    return;
                }
                const previousName = currentExercise.exerciseNameSnapshot;
                const swapped = await perform(() => service.replaceExercise({
                    sessionId: snapshot.session.id,
                    sessionExerciseId: currentExercise.id,
                    replacementExerciseId: choice.id,
                    replacementExerciseName: planned.exerciseName,
                    replacementEquipmentTags: choice.equipmentTags,
                    replacementRequiredEquipmentStations: choice.requiredEquipmentStations,
                    replacementPrimaryEquipmentStation: choice.primaryEquipmentStation,
                    planned,
                    reason: 'equipment-unavailable',
                }));
                if (swapped) {
                    setAlternativesOpen(false);
                    setNotice({tone: 'info', text: `${previousName} was replaced with ${planned.exerciseName}, with its own sets, targets, recovery and notes from the plan.`});
                }
                return;
            }
            const allowed = await catalog.alternatives(exerciseDetails, {...snapshot.session.selectionConstraints, zone: snapshot.session.trainingContext?.zone, selectedIds: snapshot.exercises.map(entry => entry.exerciseId), limit: Number.MAX_SAFE_INTEGER});
            const freshReplacement = allowed.find(entry => entry.id === replacement.id);
            if (!freshReplacement) {
                recordDiagnostic({level: 'warning', subsystem: 'GENERATOR', code: 'GENERATOR_CONSTRAINT_VIOLATION', safeMessage: 'A stale or incompatible workout replacement was refused.'});
                setError('This alternative is no longer eligible. Reopen the alternatives to refresh the choices.');
                setAlternativesOpen(false);
                return;
            }
            const previousName = currentExercise.exerciseNameSnapshot;
            const saved = await perform(() => service.replaceExercise({
                sessionId: snapshot.session.id,
                sessionExerciseId: currentExercise.id,
                replacementExerciseId: freshReplacement.id,
                replacementExerciseName: freshReplacement.name,
                replacementEquipmentTags: freshReplacement.equipmentTags,
                replacementRequiredEquipmentStations: freshReplacement.requiredEquipmentStations,
                replacementPrimaryEquipmentStation: freshReplacement.primaryEquipmentStation,
                alternativeExerciseIds: allowed.filter(entry => entry.id !== freshReplacement.id).slice(0, 5).map(entry => entry.id),
                reason: 'equipment-unavailable',
            }));
            if (saved) {
                setAlternativesOpen(false);
                setNotice({tone: 'info', text: `${previousName} was replaced with ${freshReplacement.name}. Sets, repetitions and recovery were kept; check the load before starting.`});
            }
        } catch {
            recordDiagnostic({level: 'error', subsystem: 'WORKOUT', code: 'WORKOUT_EXERCISE_REPLACE_FAILED', safeMessage: 'Workout replacement eligibility could not be checked.'});
            setError('The alternative could not be checked. Your workout is unchanged. Try again.');
        } finally { setBusy(false); }
    };
    const completeCurrentSet = () => {
        if (!service || !currentSet || load === undefined || reps === undefined || !Number.isInteger(reps)) return;
        if (!restAlarmGateway.isNativeAndroid()) void prepareRestTimerAudio();
        void perform(() => service.completeSet({sessionId: snapshot.session.id, setId: currentSet.id, actualLoadKg: load, ...(isHold ? {actualReps: 0, actualSeconds: reps} : {actualReps: reps, actualRir: rir})}));
    };
    const rateCurrentExercise = async (value: number | null) => {
        const context = snapshot.session.trainingContext as ExerciseRatingContext | undefined;
        if (!currentExercise || !context || value === null || value < 1 || value > 5) return;
        setBusy(true);
        try {
            await contextRatings.set(currentExercise.exerciseId, context, value as 1 | 2 | 3 | 4 | 5);
            setExerciseRating(value);
            setNotice({tone: 'success', text: context.goal === TEMPLATE_GOAL
                ? `${currentExercise.exerciseNameSnapshot} rated ${value}/5. The rating is saved; the plan and its order do not change.`
                : `${currentExercise.exerciseNameSnapshot} rated ${value}/5 for ${context.zone} · ${context.goal}. Future sessions will use this preference.`});
        } catch {
            setError('The rating could not be saved. Your workout is unchanged.');
        } finally {
            setBusy(false);
        }
    };
    const openExercisePreview = async (exercise: SessionExerciseRecord) => {
        if (!catalog) return;
        setPreviewExercise(exercise);
        setPreviewDetails(undefined);
        setPreviewMedia([]);
        try {
            const [details, media] = await Promise.all([catalog.get(exercise.exerciseId), resolveWorkoutExerciseMedia(catalog, exercise.exerciseId, exercise.exerciseNameSnapshot)]);
            setPreviewDetails(details);
            setPreviewMedia(media);
        } catch {
            setError('The local exercise preview could not be opened.');
        }
    };
    const addCurrentSet = async () => {
        if (!service || !currentExercise) return;
        setBusy(true);
        try {
            const result = await track(() => setAdjustmentDelta === 1
                ? service.adjustWorkingSets(snapshot.session.id, currentExercise.id)
                : service.removeWorkingSet(snapshot.session.id, currentExercise.id));
            setSnapshot(result.snapshot);
            setNotice({tone: 'info', text: programScoped
                ? `One set ${setAdjustmentDelta === 1 ? 'added to' : 'removed from'} ${setAdjustmentDelta === 1 ? result.addedExerciseName : result.reducedExerciseName} for this session only. No other exercise changed.`
                : setAdjustmentDelta === 1
                ? `One set added to ${result.addedExerciseName}; one untouched future set removed from ${result.reducedExerciseName}. Duration recalculated below.`
                : `One unstarted set removed from ${result.reducedExerciseName}.${result.addedExerciseName ? ` Time reassigned as one set for ${result.addedExerciseName}.` : ' No extra work added.'} Duration recalculated below.`});
            setSetAdjustmentOpen(false);
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : 'The set plan could not be adjusted.');
        } finally {
            setBusy(false);
        }
    };

    return <Layout title={snapshot.session.nameSnapshot} hideAppBar hideNav>
        <WorkoutProgressHeader
            sessionName={snapshot.session.nameSnapshot}
            elapsed={formatElapsedDuration(workoutElapsedSeconds)}
            completedSets={completed.length}
            totalSets={snapshot.sets.length}
            paused={snapshot.session.status === 'paused'}
            busy={busy}
            onBack={goBack}
            onTogglePause={() => void perform(() => snapshot.session.status === 'paused' ? service!.resume(snapshot.session.id) : service!.pause(snapshot.session.id))}
        />
        <ExerciseRail snapshot={snapshot} currentExercise={currentExercise} busy={busy} onSelect={switchToExercise}/>
        <Box sx={{width: '100%', maxWidth: 720, mx: 'auto', px: 2, pb: snapshot.timer ? 'calc(220px + env(safe-area-inset-bottom))' : 'calc(132px + env(safe-area-inset-bottom))'}}>
            <Stack spacing={1.5}>
                {error && <Alert severity="error" action={<Button onClick={() => navigate('/diagnostics')}>Diagnostics</Button>}>{error}</Alert>}
                <Paper sx={{p:1.5}} aria-label="Session time estimate">
                    <Stack direction="row" gap={1} flexWrap="wrap"><Chip size="small" label={`Remaining about ${Math.ceil(remainingSeconds/60)} min`}/><Chip size="small" color={overTargetSeconds > 60 ? 'warning' : 'default'} label={`Projected total ${Math.ceil(projectedSeconds/60)} min`}/>{snapshot.session.plannedDurationSeconds && <Chip size="small" variant="outlined" label={`Target ${Math.round(snapshot.session.plannedDurationSeconds/60)} min`}/>}</Stack>
                    <Typography variant="caption" color="text.secondary" sx={{display:'block',mt:1}}>{currentTiming ? `Your observed pace: about ${currentTiming.meanSecondsPerSet} sec per set, excluding recovery (${currentTiming.sampleCount} observations).` : 'Standard pace for this exercise; estimates learn from completed sessions.'} Recovery is included in the total.</Typography>
                    {overTargetSeconds > 60 && <Typography variant="body2" color="warning.main" sx={{mt:1}}>About {Math.ceil(overTargetSeconds/60)} min over your target. You can remove an unstarted set; your recovery stays the same.</Typography>}
                </Paper>
                {restAlarmGateway.isNativeAndroid() && nativeCapabilities && (nativeCapabilities.notificationPermission !== 'granted' || !nativeCapabilities.exactAlarmAllowed) && <Alert severity="warning" action={<Stack direction={{xs: 'column', sm: 'row'}} gap={1}>{nativeCapabilities.notificationPermission !== 'granted' && <Button startIcon={<NotificationsActive/>} onClick={() => void restAlarmGateway.requestNotificationPermission().then(setNativeCapabilities)}>Allow notifications</Button>}{!nativeCapabilities.exactAlarmAllowed && <Button onClick={() => void restAlarmGateway.requestExactAlarmPermission().then(() => refreshNativeCapabilities())}>Allow exact alarms</Button>}</Stack>}>Allow Android notifications and exact alarms so rest alerts fire reliably while the app is in the background.</Alert>}
                {!restAlarmGateway.isNativeAndroid() && notificationPermission !== 'granted' && notificationPermission !== 'unsupported' && <Alert severity={notificationPermission === 'denied' ? 'warning' : 'info'} action={notificationPermission === 'default' ? <Button startIcon={<NotificationsActive/>} onClick={() => void requestRestNotificationPermission().then(setNotificationPermission)}>Enable</Button> : undefined}>{notificationPermission === 'denied' ? 'Rest notifications are blocked in Chrome site settings. The in-app alarm remains enabled.' : 'Enable rest notifications to be alerted while another app screen is open or Chrome is in the background.'}</Alert>}

                {snapshot.session.notesSnapshot && <Paper component="section" aria-label="Session notes" sx={{p: 1.5}}>
                    <Box component="details" open={completed.length === 0}>
                        <Typography component="summary" fontWeight={750} sx={{minHeight: 48, display: 'flex', alignItems: 'center', cursor: 'pointer'}}>Session notes: warm-up and safety</Typography>
                        <Typography variant="body2" color="text.secondary" sx={{whiteSpace: 'pre-line'}}>{snapshot.session.notesSnapshot}</Typography>
                    </Box>
                </Paper>}

                {!allSetsDone && currentExercise && currentSet && <>
                    <Box sx={{height: {xs: 196, sm: 300}, borderRadius: '24px', overflow: 'hidden', position: 'relative', bgcolor: '#191D21', border: '1px solid rgba(255,255,255,.08)'}}>
                        <ExercisePhotos media={exerciseMedia}/>
                        <Box sx={{position: 'absolute', inset: 0, pointerEvents: 'none', background: 'linear-gradient(180deg, transparent 56%, rgba(6,9,13,.92) 100%)'}}/>
                        {exerciseDetails && <Stack direction="row" gap={0.75} flexWrap="wrap" sx={{position: 'absolute', left: 14, right: 14, bottom: 14}}><Chip size="small" label={exerciseDetails.primaryMuscles[0] ?? exerciseDetails.movementPattern}/><EquipmentBadges exercise={exerciseDetails}/></Stack>}
                    </Box>

                    <Box>
                        <Stack direction="row" gap={0.75} alignItems="center" flexWrap="wrap"><Typography variant="overline" color="primary.main">EXERCISE {snapshot.exercises.findIndex((entry) => entry.id === currentExercise.id) + 1} OF {snapshot.exercises.length}</Typography><Typography component="h2" variant="overline" color="primary.main">Set {currentSet.sequenceIndex + 1}</Typography><Typography variant="overline" color="text.secondary">OF {currentExerciseSets.length}</Typography></Stack>
                        <Typography component="h1" sx={{fontSize: {xs: 27, sm: 32}, fontWeight: 850, letterSpacing: '-.03em', lineHeight: 1.12}}>{currentExercise.exerciseNameSnapshot}</Typography>
                        <Stack direction="row" gap={0.75} alignItems="center" flexWrap="wrap" sx={{mt: 0.75}}><Chip size="small" label={`${currentSet.targetLoadKg} kg · ${isHold ? `${currentSet.targetSeconds} s hold` : `${currentSet.targetRepsMin === currentSet.targetRepsMax ? currentSet.targetRepsMin : `${currentSet.targetRepsMin}–${currentSet.targetRepsMax}`} reps`}`}/><Chip size="small" variant="outlined" label={currentSet.setKind ?? 'working'}/>{snapshot.session.trainingContext?.zone === 'lower-back-mixed' && exerciseDetails && <Chip size="small" color={exerciseDetails.primaryMuscles.includes('lower back') ? 'primary' : 'secondary'} variant="outlined" label={exerciseDetails.primaryMuscles.includes('lower back') ? 'Direct lower back' : 'Lower back secondary'}/>}</Stack>
                    </Box>

                    {currentExercise.notesSnapshot && <Alert severity="warning" icon={<InfoOutlined/>} role="note" sx={{whiteSpace: 'pre-line'}}>{currentExercise.notesSnapshot}</Alert>}

                    {isHold && <HoldTimer key={currentSet.id} seconds={currentSet.targetSeconds!}/>}

                    <Stack direction="row" gap={1.25}>
                        <MetricStepper label="Load" value={loadInput} unit="kg" step={0.5} error={load === undefined} onChange={setLoadInput}/>
                        <MetricStepper label={isHold ? 'Hold time' : 'Repetitions'} value={repsInput} unit={isHold ? 'sec' : 'reps'} step={isHold ? 5 : 1} error={!validReps} onChange={setRepsInput}/>
                    </Stack>
                    {(load === undefined || !validReps) && <Typography variant="caption" color="error.main">Enter a valid load and a whole number of {isHold ? 'seconds' : 'repetitions'}.</Typography>}
                    <Stack direction={{xs: 'column', sm: 'row'}} alignItems={{xs: 'stretch', sm: 'center'}} justifyContent="space-between" gap={1}>
                        {!isHold && <TextField select size="small" label="RIR" value={rir} onChange={(event) => setRir(Number(event.target.value))} sx={{width: 110}}>{Array.from({length: 11}, (_, value) => <MenuItem key={value} value={value}>{value}</MenuItem>)}</TextField>}
                        {programScoped ? <Typography variant="caption" color="text.secondary">The weight and repetitions you log are kept for the next sets and the next session.</Typography> : !isHold && <Stack direction={{xs: 'column', sm: 'row'}} gap={0.5} alignItems={{xs: 'stretch', sm: 'center'}}>
                            <Button variant="text" startIcon={<Save/>} disabled={busy || load === undefined || (currentSet.setKind ?? 'working') !== 'working'} onClick={() => { if (load === undefined) return; void perform(() => service!.saveDefaultLoad(snapshot.session.id, currentExercise.id, load)).then((saved) => { if (saved) setNotice({tone: 'success', text: `${load} kg saved as the default for ${currentExercise.exerciseNameSnapshot}. All remaining working sets were updated.`}); }); }}>Use {load ?? '—'} kg as default</Button>
                            <Button variant="text" startIcon={<Save/>} disabled={busy || !validReps || reps === undefined || reps < 1 || (currentSet.setKind ?? 'working') !== 'working'} onClick={() => { if (reps === undefined || reps < 1) return; void perform(() => service!.saveDefaultReps(snapshot.session.id, currentExercise.id, reps)).then((saved) => { if (saved) setNotice({tone: 'success', text: `${reps} repetitions saved as the default for ${currentExercise.exerciseNameSnapshot}. All remaining working sets were updated.`}); }); }}>Use {validReps && reps !== undefined ? reps : '—'} reps as default</Button>
                        </Stack>}
                    </Stack>

                    {snapshot.session.trainingContext && <Paper sx={{p: 1.5, bgcolor: 'rgba(250,190,80,.06)'}}>
                        <Stack direction={{xs: 'column', sm: 'row'}} justifyContent="space-between" alignItems={{xs: 'flex-start', sm: 'center'}} gap={1}>
                            <Box><Typography fontWeight={750}>Rate for this training type</Typography><Typography variant="body2" color="text.secondary">{focusLabel(snapshot.session.trainingContext.zone)} · {snapshot.session.trainingContext.goal === TEMPLATE_GOAL ? 'ready-made plan' : snapshot.session.trainingContext.goal}. This does not change ratings in another body area.</Typography></Box>
                            <Stack direction="row" aria-label={`Rate ${currentExercise.exerciseNameSnapshot} out of 5 for this training type`}>{[1, 2, 3, 4, 5].map((value) => <IconButton key={value} aria-label={`${value} out of 5`} disabled={busy} onClick={() => void rateCurrentExercise(value)} sx={{width: 48, height: 48, color: value <= exerciseRating ? 'warning.main' : 'text.secondary'}}>{value <= exerciseRating ? <Star/> : <StarBorder/>}</IconButton>)}</Stack>
                        </Stack>
                    </Paper>}

                    {loadRecommendation && <Paper sx={{p: 1.5, bgcolor: 'rgba(200,243,107,.07)', borderColor: 'rgba(200,243,107,.24)'}}>
                        <Stack spacing={0.75}>
                            <Stack direction="row" justifyContent="space-between" alignItems="center" gap={1} flexWrap="wrap">
                                <Box><Typography variant="caption" color="primary.main">GOAL LOAD GUIDE</Typography><Typography fontWeight={800}>{loadRecommendation.status === 'recommended' && loadRecommendation.loadMinKg !== undefined && loadRecommendation.loadMaxKg !== undefined ? loadRecommendation.loadMinKg === loadRecommendation.loadMaxKg ? `${loadRecommendation.loadMinKg} kg` : `${loadRecommendation.loadMinKg}–${loadRecommendation.loadMaxKg} kg` : 'Calibration set needed'}</Typography></Box>
                                <Stack direction="row" gap={0.75} flexWrap="wrap"><Chip size="small" label={`${currentSet.targetRepsMin}–${currentSet.targetRepsMax} reps`}/><Chip size="small" variant="outlined" label={`RIR ${currentSet.targetRir}`}/>{loadRecommendation.status === 'recommended' && <Chip size="small" color="primary" variant="outlined" label={`${loadRecommendation.confidence} confidence`}/>}</Stack>
                            </Stack>
                            <Typography variant="body2" color="text.secondary">{loadRecommendation.reason}</Typography>
                            {loadRecommendation.status === 'recommended' && loadRecommendation.suggestedLoadKg !== undefined && loadRecommendation.suggestedLoadKg !== currentSet.targetLoadKg && <Button sx={{alignSelf: 'flex-start'}} variant="outlined" onClick={() => setLoadInput(String(loadRecommendation.suggestedLoadKg))}>Use suggested {loadRecommendation.suggestedLoadKg} kg</Button>}
                            <Typography variant="caption" color="text.secondary">This guide never changes your target or your saved manual defaults by itself.</Typography>
                        </Stack>
                    </Paper>}

                    <Paper sx={{p: 1.5, bgcolor: 'rgba(126,161,248,.07)', borderColor: 'rgba(126,161,248,.2)'}}>
                        <Stack direction="row" justifyContent="space-between" alignItems="center" gap={1}>
                            <Box><Typography variant="caption" color="text.secondary">LAST SESSION</Typography>{previousPerformance ? <Typography fontWeight={750}>{previousPerformance.sets.map((set) => `${set.loadKg} kg × ${set.seconds === undefined ? set.reps : `${set.seconds} s`}`).join(' · ')}</Typography> : <Typography color="text.secondary">No previous performance</Typography>}</Box>
                            <Chip size="small" color="secondary" variant="outlined" label="Previous"/>
                        </Stack>
                    </Paper>

                    {exerciseDetails && <Paper sx={{p: 1.5, bgcolor: '#15181B'}}>
                        <Stack direction="row" gap={1} alignItems="flex-start"><InfoOutlined color="primary" fontSize="small"/><Box sx={{flex: 1}}><Typography component="h2" fontWeight={750}>How to move</Typography><Typography variant="body2" color="text.secondary">{shortInstruction(exerciseDetails.setupInstructions)}</Typography></Box><IconButton aria-label={instructionsOpen ? 'Hide technique' : 'Show technique'} onClick={() => setInstructionsOpen((open) => !open)}>{instructionsOpen ? <Close/> : <ExpandMore/>}</IconButton></Stack>
                        <Collapse in={instructionsOpen}><Box component="ol" sx={{pl: 3, mb: 0}}>{exerciseDetails.executionSteps.slice(0, 3).map((step) => <Typography component="li" variant="body2" key={step} sx={{mt: 1}}>{step}</Typography>)}{exerciseDetails.breathingCue && <Typography component="li" variant="body2" sx={{mt: 1}}>Breathing: {exerciseDetails.breathingCue}</Typography>}</Box></Collapse>
                    </Paper>}

                    <Paper sx={{p: 1.5, bgcolor: 'rgba(200,243,107,.05)'}}>
                        <Typography component="h2" fontWeight={750}>Machine occupied?</Typography>
                        <Typography variant="body2" color="text.secondary" sx={{mt: 0.25}}>Do this exercise later without losing progress, or choose a compatible alternative before logging its first set.</Typography>
                        <Stack direction={{xs: 'column', sm: 'row'}} gap={1} sx={{mt: 1.25}}>
                            <Button variant="outlined" startIcon={<SkipNext/>} disabled={busy || !canSwitchExercise} onClick={() => void deferCurrentExercise()}>Do later</Button>
                            <Button variant="outlined" disabled={!exerciseDetails} onClick={() => setEquipmentEdit(exerciseDetails)}>Correct equipment</Button>
                            <Button variant="outlined" startIcon={<SwapHoriz/>} disabled={busy || !canReplaceCurrent || !exerciseDetails} onClick={() => void openAlternatives()}>Choose alternative</Button>
                            <Button variant="outlined" startIcon={<AddCircleOutline/>} disabled={busy || !canTradeSet} onClick={() => {setSetAdjustmentDelta(1);setSetAdjustmentOpen(true);}}>Add one set</Button>
                            <Button variant="outlined" startIcon={<RemoveCircleOutline/>} disabled={busy || !canRemoveSet} onClick={() => {setSetAdjustmentDelta(-1);setSetAdjustmentOpen(true);}}>Remove one set</Button>
                        </Stack>
                        {!canReplaceCurrent && <Typography variant="caption" color="text.secondary" sx={{display: 'block', mt: 1}}>{programScoped && !planTemplate ? 'This program keeps its own exercises and limits. Use Do later instead of swapping.' : 'An exercise with logged sets cannot be rewritten. Use Do later instead.'}</Typography>}
                    </Paper>


                </>}

                {allSetsDone && <StatePanel title="All sets are complete" description="Review the summary, then finish the workout. This action is safe to retry without creating duplicates." icon={<Flag/>}/>}

                <Paper component="section" aria-labelledby="workout-plan-title" sx={{p: 1.5, position: 'relative'}}>
                    <Typography id="workout-plan-title" component="h2" variant="h6" sx={{minHeight: 48, display: 'flex', alignItems: 'center', pr: 6}}>Workout plan · {snapshot.exercises.length} exercises</Typography>
                    <IconButton aria-label={planOpen ? 'Hide workout plan' : 'Show workout plan'} onClick={() => setPlanOpen((open) => !open)} sx={{position: 'absolute', top: 8, right: 8}}><ExpandMore sx={{transform: planOpen ? 'rotate(180deg)' : 'none', transition: 'transform 180ms'}}/></IconButton>
                    <Collapse in={planOpen}><Stack sx={{mt: 1}}>{snapshot.exercises.map((exercise, exerciseIndex) => {
                        const exerciseSets = snapshot.sets.filter((entry) => entry.sessionExerciseId === exercise.id);
                        const completedSets = exerciseSets.filter((entry) => entry.status === 'completed').length;
                        const isCurrent = exercise.id === currentExercise?.id && !allSetsDone;
                        const canSwitch = !isCurrent && completedSets < exerciseSets.length;
                        const equipment = equipmentStation({exerciseId: exercise.exerciseId, equipmentTags: exercise.equipmentTagsSnapshot, equipmentStation: exercise.equipmentStationSnapshot, requiredEquipmentStations: exercise.requiredEquipmentStationsSnapshot});
                        const previous = snapshot.exercises[exerciseIndex - 1];
                        const previousEquipment = previous ? equipmentStation({exerciseId: previous.exerciseId, equipmentTags: previous.equipmentTagsSnapshot, equipmentStation: previous.equipmentStationSnapshot, requiredEquipmentStations: previous.requiredEquipmentStationsSnapshot}) : undefined;
                        return <React.Fragment key={exercise.id}>{equipment !== previousEquipment && <Box sx={{pt: exerciseIndex ? 1.5 : 0.5, pb: 0.75, borderTop: exerciseIndex ? 1 : 0, borderColor: 'divider'}}><EquipmentBadge station={equipment}/></Box>}<Stack direction={{xs: 'column', sm: 'row'}} justifyContent="space-between" alignItems={{xs: 'stretch', sm: 'center'}} gap={1} sx={{py: 1, pl: 1, borderLeft: `3px solid ${EQUIPMENT_STATIONS[equipment].color}`, borderBottom: 1, borderBottomColor: 'divider'}}><Button color="inherit" startIcon={<Visibility/>} onClick={() => void openExercisePreview(exercise)} sx={{justifyContent: 'flex-start', textAlign: 'left', minHeight: 48, minWidth: 0}}><Box minWidth={0}><Typography fontWeight={700}>{exercise.exerciseNameSnapshot}</Typography><Typography variant="body2" color="text.secondary">{exercise.prescriptionSnapshot}</Typography><EquipmentBadges exercise={{exerciseId: exercise.exerciseId, equipmentTags: exercise.equipmentTagsSnapshot, equipmentStation: exercise.equipmentStationSnapshot, requiredEquipmentStations: exercise.requiredEquipmentStationsSnapshot}}/></Box></Button><Stack direction="row" gap={1} alignItems="center" justifyContent="space-between"><Chip size="small" color={isCurrent ? 'primary' : exercise.status === 'completed' ? 'success' : 'default'} label={isCurrent ? 'Current' : `${completedSets}/${exerciseSets.length} sets`}/>{canSwitch && <Button size="small" variant="outlined" startIcon={<SwapHoriz/>} disabled={busy} onClick={() => switchToExercise(exercise)}>Switch here</Button>}</Stack></Stack></React.Fragment>;
                    })}</Stack></Collapse>
                </Paper>

                <Paper component="section" sx={{p: 1.5}}>
                    <Typography component="h2" variant="h6">Session controls</Typography>
                    <Stack spacing={1.5} sx={{mt: 1.5}}>
                        <TextField select fullWidth label="Rest for this session" value={snapshot.session.restOverrideSeconds ?? 'exercise-defaults'} disabled={busy} onChange={(event) => void perform(() => service!.setRestOverride(snapshot.session.id, event.target.value === 'exercise-defaults' ? undefined : Number(event.target.value)))} helperText="Applies to the next rest timer.">
                            <MenuItem value="exercise-defaults">Exercise defaults</MenuItem>
                            {[30, 45, 60, 90, 120, 150, 180, 240, 300].map((seconds) => <MenuItem key={seconds} value={seconds}>{seconds < 60 ? `${seconds} sec` : `${Math.floor(seconds / 60)}${seconds % 60 ? ':30' : ':00'} min`}</MenuItem>)}
                        </TextField>
                        <Stack direction={{xs: 'column', sm: 'row'}} gap={1}><SecondaryButton startIcon={<Undo/>} disabled={!latestCompleted || busy} onClick={() => latestCompleted && void perform(() => service!.undoSet(snapshot.session.id, latestCompleted.id))}>Undo last set</SecondaryButton>{!allSetsDone && <Button color="error" variant="outlined" startIcon={<Flag/>} onClick={() => setFinishOpen(true)}>Finish workout</Button>}</Stack>
                    </Stack>
                </Paper>
            </Stack>
        </Box>

        <WorkoutNotice message={notice?.text} tone={notice?.tone} aboveRest={!allSetsDone && Boolean(snapshot.timer)} onClose={() => setNotice(undefined)}/>

        {allSetsDone && <WorkoutActionBar><Button fullWidth variant="contained" size="large" startIcon={<Flag/>} onClick={() => setFinishOpen(true)}>Finish workout</Button></WorkoutActionBar>}

        {!allSetsDone && currentSet && <WorkoutActionBar>{snapshot.timer ? <Stack spacing={1.25}><RestAction
            remaining={formatTimer(restSeconds)}
            paused={snapshot.timer.status === 'paused'}
            busy={busy}
            onAdjust={(seconds) => { if (service) updateRest(() => service.adjustTimer(snapshot.session.id, seconds)); }}
            onTogglePause={() => { if (service) updateRest(() => snapshot.timer?.status === 'paused' ? service.resumeTimer(snapshot.session.id) : service.pauseTimer(snapshot.session.id)); }}
            onSkip={() => { if (service) updateRest(() => service.skipTimer(snapshot.session.id)); }}
        /><CompleteSetAction
            busy={busy}
            disabled={snapshot.session.status === 'paused' || load === undefined || !validReps}
            canGoPrevious={canSwitchExercise}
            canGoNext={canSwitchExercise}
            onPrevious={() => switchNeighborExercise(-1)}
            onComplete={completeCurrentSet}
            onNext={() => switchNeighborExercise(1)}
        /></Stack> : <CompleteSetAction
            busy={busy}
            disabled={snapshot.session.status === 'paused' || load === undefined || !validReps}
            canGoPrevious={canSwitchExercise}
            canGoNext={canSwitchExercise}
            onPrevious={() => switchNeighborExercise(-1)}
            onComplete={completeCurrentSet}
            onNext={() => switchNeighborExercise(1)}
        />}</WorkoutActionBar>}

        <Dialog open={finishOpen} onClose={() => setFinishOpen(false)}><DialogTitle>Finish workout?</DialogTitle><DialogContent><Typography>Remaining sets will stay incomplete in this summary.</Typography>{snapshot.session.programId && completed.length === 0 && <Typography sx={{mt: 1}}>No set is completed, so your program will stay on this day.</Typography>}</DialogContent><DialogActions><Button onClick={() => setFinishOpen(false)}>Continue</Button><Button variant="contained" color="error" startIcon={<Flag/>} onClick={() => void perform(async () => { const result = await service!.finish(snapshot.session.id); navigate(`/workout/summary/${snapshot.session.id}`); return result; })}>Finish</Button></DialogActions></Dialog>
        <Dialog open={setAdjustmentOpen} onClose={() => !busy && setSetAdjustmentOpen(false)}><DialogTitle>{setAdjustmentDelta === 1 ? 'Add one set?' : 'Remove one set?'}</DialogTitle><DialogContent><Typography>{programScoped ? `${setAdjustmentDelta === 1 ? 'Add one working set to' : 'Remove one unstarted working set from'} ${currentExercise?.exerciseNameSnapshot}, for this session only. No other exercise changes and the saved plan stays as it is.` : setAdjustmentDelta === 1 ? `Add one working set to ${currentExercise?.exerciseNameSnapshot} and remove one untouched future set with the closest estimated duration.` : `Remove one unstarted working set from ${currentExercise?.exerciseNameSnapshot}. If there is room within your time target, the app assigns a set to an untouched exercise. If you are already over time, it adds no work.`} The remaining duration is recalculated. Logged sets and recovery are preserved.</Typography></DialogContent><DialogActions><Button disabled={busy} onClick={() => setSetAdjustmentOpen(false)}>Cancel</Button><Button variant="contained" disabled={busy || (setAdjustmentDelta === 1 ? !canTradeSet : !canRemoveSet)} onClick={() => void addCurrentSet()}>Adjust plan</Button></DialogActions></Dialog>
        {equipmentNotice && <Dialog open onClose={() => setEquipmentNotice('')}><DialogTitle>Equipment saved</DialogTitle><DialogContent><Typography>{equipmentNotice}</Typography></DialogContent><DialogActions><Button onClick={() => setEquipmentNotice('')}>OK</Button></DialogActions></Dialog>}
        {equipmentEdit && <EquipmentEditorDialog exercise={equipmentEdit} open onClose={() => setEquipmentEdit(undefined)} onSaved={async () => {
            const updated = await catalog?.get(equipmentEdit.id);
            if (updated?.id === exerciseDetails?.id) setExerciseDetails(updated);
            if (updated?.id === previewDetails?.id) setPreviewDetails(updated);
            setEquipmentNotice('Saved for future sessions and alternatives. The current workout order and completed sets are unchanged.');
        }}/>}
        <Dialog open={Boolean(previewExercise)} onClose={() => setPreviewExercise(undefined)} fullScreen>
            <DialogTitle component="div"><Stack direction="row" justifyContent="space-between" alignItems="center"><Box><Typography variant="overline" color="primary.main">UPCOMING EXERCISE</Typography><Typography variant="h5" component="h2">{previewExercise?.exerciseNameSnapshot}</Typography></Box><IconButton aria-label="Close exercise preview" onClick={() => setPreviewExercise(undefined)}><Close/></IconButton></Stack></DialogTitle>
<DialogContent dividers><Stack spacing={2}><Box sx={{height: {xs: 300, sm: 430}}}><ExercisePhotos media={previewMedia}/></Box><Stack direction="row" gap={0.75} flexWrap="wrap">{snapshot.session.trainingContext?.zone === 'lower-back-mixed' && previewDetails && <Chip color={previewDetails.primaryMuscles.includes('lower back') ? 'primary' : 'secondary'} variant="outlined" label={previewDetails.primaryMuscles.includes('lower back') ? 'Direct lower back' : 'Lower back secondary'}/>}<Chip label={previewExercise?.prescriptionSnapshot}/>{previewDetails?.equipmentTags.map((entry) => <Chip key={entry} variant="outlined" label={entry}/>)}</Stack>{previewExercise?.notesSnapshot && <Alert severity="warning" sx={{whiteSpace: 'pre-line'}}>{previewExercise.notesSnapshot}</Alert>}{previewDetails && <><EquipmentBadges exercise={previewDetails}/><Button variant="outlined" onClick={() => setEquipmentEdit(previewDetails)}>Correct equipment</Button><Typography variant="h6">How to move</Typography><Typography color="text.secondary">{previewDetails.setupInstructions}</Typography><Box component="ol" sx={{pl: 3, m: 0}}>{previewDetails.executionSteps.slice(0, 4).map((step) => <Typography key={step} component="li" sx={{mb: 1}}>{step}</Typography>)}</Box></>}</Stack></DialogContent>
        </Dialog>
        <Dialog open={alternativesOpen} onClose={() => !busy && setAlternativesOpen(false)} fullScreen>
            <DialogTitle component="div"><Stack direction="row" alignItems="center" justifyContent="space-between" gap={1}><Box><Typography variant="overline" color="primary.main">MACHINE OCCUPIED</Typography><Typography variant="h5" component="h2">Choose an alternative</Typography></Box><IconButton aria-label="Close alternatives" disabled={busy} onClick={() => setAlternativesOpen(false)}><Close/></IconButton></Stack></DialogTitle>
<DialogContent dividers><Typography color="text.secondary" sx={{mb: 2}}>{planTemplate ? 'Only the other exercises of this plan are offered. Each brings its own saved repetitions or hold, recovery, notes and weight, with no more sets than planned for it.' : 'The set count, repetition target and recovery stay unchanged. The replacement load uses its saved history when available; otherwise it starts at 0 kg.'}</Typography><Typography color="text.secondary" sx={{mb: 2}}>{snapshot.session.trainingContext?.zone ? `Training focus: ${focusLabel(snapshot.session.trainingContext.zone)}. ` : 'Alternatives match the current exercise target. '}{snapshot.session.selectionConstraints?.equipment ? 'Your selected resistance equipment is respected. Check all support badges before choosing.' : 'This older or manual session has no saved equipment filter. Check the required equipment before choosing.'}</Typography><Stack spacing={1.25}>{replacementOptions.map((option) => {
                return <Paper key={option.id} variant="outlined" sx={{overflow: 'hidden'}}><Stack direction="row" gap={1.5} alignItems="center"><Box sx={{width: 96, height: 96, flexShrink: 0}}><ExercisePhotos exercise={option} compact/></Box><Box sx={{flex: 1, py: 1.25, pr: 1.25, minWidth: 0}}><Typography fontWeight={750}>{option.name}</Typography>{snapshot.session.trainingContext?.zone === 'lower-back-mixed' && <Chip size="small" color={option.primaryMuscles.includes('lower back') ? 'primary' : 'secondary'} variant="outlined" label={option.primaryMuscles.includes('lower back') ? 'Direct lower back' : 'Lower back secondary'} sx={{mt: 0.5}}/>}<Typography variant="body2" color="text.secondary">{option.primaryMuscles.join(', ')} · {option.equipmentTags.join(', ')}</Typography><EquipmentBadges exercise={option}/><Button sx={{mt: 1}} variant="contained" size="small" disabled={busy} onClick={() => void replaceCurrentExercise(option)}>Use this exercise</Button></Box></Stack></Paper>;
            })}{replacementOptions.length === 0 && <StatePanel title="No compatible alternative" description="Use Do later and return when the equipment becomes available." icon={<FitnessCenter/>}/>}</Stack></DialogContent>
        </Dialog>
    </Layout>;
}
