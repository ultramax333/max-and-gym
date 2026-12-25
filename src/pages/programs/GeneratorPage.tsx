import React, {useEffect, useRef, useState} from 'react';
import {Alert, Box, Button, Card, CardContent, Checkbox, Chip, Collapse, Dialog, DialogActions, DialogContent, DialogTitle, Divider, FormControl, FormControlLabel, IconButton, InputLabel, MenuItem, Paper, Select, Snackbar, Stack, TextField, ToggleButton, ToggleButtonGroup, Typography} from '@mui/material';
import {AutoAwesome, Block, Edit, ExpandMore, Favorite, FavoriteBorder, FitnessCenter, KeyboardArrowDown, KeyboardArrowUp, PlayArrow, Save, Schedule, Search, Tune} from '@mui/icons-material';
import {useNavigate, useParams} from 'react-router-dom';
import {useLiveQuery} from 'dexie-react-hooks';
import Layout from '../../components/layout';
import {PrimaryButton, ScreenContainer, SectionHeader} from '../../components/ui/UiPrimitives';
import {db} from '../../db/db';
import {ExerciseCatalogRepository} from '../../exerciseCatalog/ExerciseCatalogRepository';
import {ExerciseContextRatingRepository} from '../../exerciseCatalog/ExerciseContextRatingRepository';
import {LibraryExercise} from '../../exerciseCatalog/types';
import {GENERATOR_VERSION as BUILD_GENERATOR_VERSION, EXERCISE_SEED_VERSION, PROGRAM_SEED_VERSION} from '../../config/buildIdentity';
import {generateCoreSession} from '../../generator/coreWarmup';
import {generateProgram, regenerateAccessories, stableHash} from '../../generator/deterministicGenerator';
import {GeneratedCoreSession, GeneratedExercise, GeneratedProgram, GeneratorCandidate, GeneratorInput, GoalBlend} from '../../generator/types';
import {generateQuickSession, quickSessionDuration, matchesQuickSessionZone, quickSessionReplacementCandidates, QUICK_SESSION_DURATIONS, QUICK_SESSION_ZONES, QuickSessionZone, LOWER_BACK_MAX_DURATION_MINUTES, MIXED_LOWER_BACK_MAX_DURATION_MINUTES} from '../../generator/quickSession';
import {ProgramRepository} from '../../programs/ProgramRepository';
import {generatedSessionWorkoutInput} from '../../programs/workoutSnapshot';
import {DexieWorkoutRepository} from '../../workout/DexieWorkoutRepository';
import {WorkoutApplicationService} from '../../workout/WorkoutApplicationService';
import {ProgramDetail, ProgramDurationMinutes} from '../../programs/types';
import {ProgramDetailPage, ProgramListPage} from './ProgramPages';
import {PROGRAM_TEMPLATES, TEMPLATE_GOAL} from '../../programs/templates';
import {generateTemplateSession, templateAlternatives, templateExercise, templatePool, templateReplacementSets, templateWorkoutInput} from '../../generator/templateSession';
import {TemplateExerciseDetails} from './TemplateExerciseDetails';
import {RELEASE_DEFAULTS} from '../../config/releaseDefaults';
import {QuickSessionGenerationStateRepository} from '../../generator/QuickSessionGenerationStateRepository';
import {hasAvailableEquipment} from '../../generator/constraints';
import {ExerciseLoadRecommendation, recommendExerciseLoad} from '../../workout/loadRecommendation';
import {ExercisePhotos} from '../../components/ui/ExercisePhotos';
import {recordDiagnostic} from '../../diagnostics/service';
import {EquipmentBadges} from '../../components/ui/EquipmentBadge';
import {isReviewedSecondaryLowerBack, isSelectionEligible} from '../../exerciseCatalog/selection';
import {GymPreferenceRepository} from '../../gym/GymPreferenceRepository';
import {GENERATOR_EQUIPMENT, GeneratorEquipmentPreferenceRepository} from '../../generator/GeneratorEquipmentPreferenceRepository';
import {CrowdMode, GYM_LOCATIONS, GymLocationId, occupancyLabel, occupancyLevel} from '../../gym/occupancy';

const catalog = new ExerciseCatalogRepository(db);
const programs = new ProgramRepository(db);
const workout = new WorkoutApplicationService(new DexieWorkoutRepository(db));
const quickSessionState = new QuickSessionGenerationStateRepository(db);
const contextRatings = new ExerciseContextRatingRepository(db);
const gymPreferences = new GymPreferenceRepository(db);
const equipmentPreferences = new GeneratorEquipmentPreferenceRepository(db);
const allEquipment = GENERATOR_EQUIPMENT;
// Ready-made sessions sit next to the leg areas in the list, but are not generator zones.
const bodyAreaOptions = QUICK_SESSION_ZONES.flatMap((entry) => [
    {value: entry.value as string, label: entry.label},
    ...(entry.value === 'lower-body' ? PROGRAM_TEMPLATES.map((template) => ({value: template.id, label: template.areaLabel})) : []),
]);
type SelectableGoal = Exclude<GoalBlend, 'balanced'>;
const goalRecovery: Record<SelectableGoal, number> = {strength: 180, hypertrophy: 90, endurance: 60};

function formatLoadRange(recommendation: ExerciseLoadRecommendation): string {
    if (recommendation.loadMinKg === undefined || recommendation.loadMaxKg === undefined) return 'Load calibration needed';
    return recommendation.loadMinKg === recommendation.loadMaxKg
        ? `${recommendation.loadMinKg} kg suggested`
        : `${recommendation.loadMinKg}–${recommendation.loadMaxKg} kg suggested`;
}

async function loadAdviceForProgram(program: GeneratedProgram): Promise<Record<string, ExerciseLoadRecommendation>> {
    const entries = await Promise.all(program.days.flatMap((day) => day.exercises).map(async (exercise) => {
        const history = await workout.exerciseHistoryList(exercise.exerciseId, undefined, 3);
        return [exercise.exerciseId, recommendExerciseLoad({
            repsMin: exercise.prescription.repsMin,
            repsMax: exercise.prescription.repsMax,
            targetRir: exercise.prescription.targetRir,
            history,
        })] as const;
    }));
    return Object.fromEntries(entries);
}

// Checked equipment is remembered on this device and shared by both generators.
function useEquipmentPreference(onError: (message: string) => void) {
    const [equipment, setEquipment] = useState(allEquipment);
    const changedRef = useRef(false);
    useEffect(() => {
        let active = true;
        void equipmentPreferences.get().then((saved) => {
            // A choice made before the load finished wins over the stored one.
            if (active && !changedRef.current) setEquipment(saved);
        }).catch(() => {
            if (active) onError('Could not load your equipment choice. All equipment is shown as available.');
            recordDiagnostic({level: 'error', subsystem: 'UI', code: 'GENERATOR_EQUIPMENT_PREFERENCE_FAILED', safeMessage: 'Generator equipment preference load failed.'});
        });
        return () => { active = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    const changeEquipment = (next: string[]) => {
        changedRef.current = true;
        setEquipment(next);
        void equipmentPreferences.save(next).catch(() => {
            onError('Could not save your equipment choice on this device.');
            recordDiagnostic({level: 'error', subsystem: 'UI', code: 'GENERATOR_EQUIPMENT_PREFERENCE_FAILED', safeMessage: 'Generator equipment preference save failed.'});
        });
    };
    return [equipment, changeEquipment] as const;
}

function EquipmentPreferenceHint({onSelectAll}: {onSelectAll: () => void}) {
    return <Stack direction="row" alignItems="center" justifyContent="space-between" gap={1}><Typography variant="caption" color="text.secondary">Your choice is remembered on this device.</Typography><Button size="small" onClick={onSelectAll}>Select all</Button></Stack>;
}

export function ProgramsWithGeneratorPage() {
    const navigate = useNavigate();
    return <><Box sx={{position: 'fixed', zIndex: 1300, bottom: {xs: 88, md: 24}, right: {xs: 16, md: 32}}}><Button variant="contained" startIcon={<AutoAwesome/>} onClick={() => navigate('/programs/generate')}>Generate</Button></Box><ProgramListPage/></>;
}

export function ProgramDetailWithGeneratorActions() {
    const {programId = ''} = useParams();
    const program = useLiveQuery(() => programs.get(programId), [programId]);
    const [message, setMessage] = useState('');
    const regenerate = async () => {
        if (!program?.generatorInputSnapshot || !program.generatorProgramSnapshot) return;
        const {inputHash: _inputHash, ...input} = JSON.parse(program.generatorInputSnapshot) as GeneratorInput & {inputHash?: string};
        void _inputHash;
        const previous = JSON.parse(program.generatorProgramSnapshot) as GeneratedProgram;
        const candidates = await catalog.list({status: 'eligible'}) as GeneratorCandidate[];
        const result = regenerateAccessories(previous, input, candidates);
        if (!result.ok) { setMessage(result.message); return; }
        await programs.applyRegeneratedAccessories(program.id, result.program);
        setMessage('Accessories regenerated; locked exercises are unchanged.');
    };
    return <><Box sx={{position: 'fixed', zIndex: 1300, bottom: {xs: 88, md: 24}, right: {xs: 16, md: 32}}}>{program?.source === 'generator' && program.weeklyFrequency > 1 && <Button variant="contained" startIcon={<AutoAwesome/>} onClick={() => void regenerate()}>Regenerate accessories</Button>}</Box>{message && <Alert severity="info" sx={{position: 'fixed', zIndex: 1400, bottom: {xs: 144, md: 80}, right: {xs: 16, md: 32}}}>{message}</Alert>}<ProgramDetailPage/></>;
}

function QuickSessionBuilder() {
    const navigate = useNavigate();
    const [zone, setZone] = useState<QuickSessionZone>('arms');
    const [templateId, setTemplateId] = useState<string>();
    const template = PROGRAM_TEMPLATES.find((entry) => entry.id === templateId);
    const [duration, setDuration] = useState<ProgramDurationMinutes>(45);
    const [goal, setGoal] = useState<SelectableGoal>('hypertrophy');
    const [sessionRestSeconds, setSessionRestSeconds] = useState(90);
    // A ready-made plan has its own rest for each exercise, kept unless another one is chosen.
    const [templateRest, setTemplateRest] = useState<number | 'planned'>('planned');
    const [savedTemplate, setSavedTemplate] = useState<ProgramDetail>();
    const templateRows = template && savedTemplate?.id === template.id ? templatePool(template, savedTemplate) : [];
    const mixed = !template && zone === 'lower-back-mixed';
    const [seed, setSeed] = useState('maxgym-session-01');
    const [variationNumber, setVariationNumber] = useState(1);
    const [preview, setPreview] = useState<GeneratedProgram>();
    const [loadAdvice, setLoadAdvice] = useState<Record<string, ExerciseLoadRecommendation>>({});
    const [libraryExercises, setLibraryExercises] = useState<LibraryExercise[]>([]);
    const [replaceIndex, setReplaceIndex] = useState<number | null>(null);
    const [replacementSearch, setReplacementSearch] = useState('');
    // The last "Never suggest", while it can still be undone.
    const [blocked, setBlocked] = useState<{exercise: LibraryExercise; message: string; generation: number; previous?: GeneratedProgram}>();
    const generationRef = useRef(0);
    const [error, setError] = useState('');
    const [equipment, changeEquipment] = useEquipmentPreference(setError);
    const [busy, setBusy] = useState(false);
    const [advancedOpen, setAdvancedOpen] = useState(false);
    const [gymId, setGymId] = useState<GymLocationId>('tunnel');
    const [crowdMode, setCrowdMode] = useState<CrowdMode>('auto');
    const [gymSaving, setGymSaving] = useState(false);
    const gymSavingRef = useRef(false);
    const [clock, setClock] = useState(() => new Date());
    const currentOccupancy = occupancyLevel(gymId, clock, crowdMode);
    useEffect(() => {
        const interval = window.setInterval(() => setClock(new Date()), 60000);
        return () => window.clearInterval(interval);
    }, []);
    const saveGym = async (next: GymLocationId) => {
        if (gymSavingRef.current) return;
        gymSavingRef.current = true;
        setGymSaving(true);
        try {
            await gymPreferences.save({gymId: next, crowdMode: 'auto'});
            setGymId(next); setPreview(undefined); setError('');
        } catch {
            setError('Could not save your gym. Try again.');
            recordDiagnostic({level: 'error', subsystem: 'UI', code: 'GYM_PREFERENCE_FAILED', safeMessage: 'Gym preference save failed.'});
        } finally { gymSavingRef.current = false; setGymSaving(false); }
    };

    useEffect(() => {
        let active = true;
        void quickSessionState.get(zone).then((state) => { if (active) setVariationNumber(state.nextVariation); });
        return () => { active = false; };
    }, [zone]);
    useEffect(() => {
        let active = true;
        void gymPreferences.get().then((preference) => {
            if (!active) return;
            setGymId(preference.gymId);
            // Manual observations apply only while this generator is open.
            setCrowdMode('auto');
        }).catch(() => {
            if (active) setError('Could not load your gym preference. The default gym is shown.');
            recordDiagnostic({level: 'error', subsystem: 'UI', code: 'GYM_PREFERENCE_FAILED', safeMessage: 'Gym preference load failed.'});
        });
        return () => { active = false; };
    }, []);

    const generate = async () => {
        generationRef.current += 1;
        setBusy(true);
        setError('');
        try {
            // A plan's own exercises are never picked by the generator, so the whole library is needed for it.
            const catalogExercises = await catalog.list(template ? {} : {status: 'eligible'});
            setLibraryExercises(catalogExercises);
            const candidates = catalogExercises as GeneratorCandidate[];
            const saved = template && await programs.addTemplate(template, (id) => catalog.get(id));
            setSavedTemplate(saved);
            const context = template ? {zone: template.trainingZone, goal: TEMPLATE_GOAL} as const : {zone, goal};
            const generationState = await quickSessionState.get(zone);
            const ratings = await contextRatings.list(context);
            const exerciseTimingProfiles = await workout.exerciseTimingProfiles(context.goal);
            const variation = generationState.nextVariation;
            const recentExerciseIds = [...new Set(generationState.recentGenerations.flat())];
            const input: GeneratorInput = {
                frequency: 1,
                durationMinutes: duration,
                goal,
                equipment,
                priorityMuscles: [],
                variation: 'moderate',
                blockedExerciseIds: [],
                blockedTags: [],
                favouriteExerciseIds: [],
                neverSuggestExerciseIds: [],
                recentExerciseIds,
                contextualExerciseRatings: ratings.map((entry) => ({exerciseId: entry.exerciseId, rating: entry.rating})),
                exerciseTimingProfiles,
                stableExercises: [],
                coreMinutes: 10,
                lowBackComfortWarmup: true,
                sessionRestSeconds: !template ? sessionRestSeconds : templateRest === 'planned' ? undefined : templateRest,
                gymContext: {gymId, occupancyLevel: occupancyLevel(gymId, new Date(), crowdMode), evaluatedAt: new Date().toISOString()},
                seed: `${seed}:variation-${variation}`,
                generatorVersion: BUILD_GENERATOR_VERSION,
                exerciseSeedVersion: EXERCISE_SEED_VERSION,
                programSeedVersion: PROGRAM_SEED_VERSION,
            };
            const result = template && saved ? generateTemplateSession(input, template, saved, candidates) : generateQuickSession(input, candidates, zone);
            if (!result.ok) {
                setPreview(undefined);
                setLoadAdvice({});
                setError(result.message);
            } else {
                setPreview(result.program);
                // Loads of a ready-made plan are only changed by the user.
                setLoadAdvice(template ? {} : await loadAdviceForProgram(result.program));
                setReplaceIndex(null);
                if (!template) {
                    const nextState = await quickSessionState.record(zone, variation, result.program.days[0].exercises.map((exercise) => exercise.exerciseId));
                    setVariationNumber(nextState.nextVariation);
                }
            }
        } catch (reason) {
            setPreview(undefined);
            setError(reason instanceof Error ? reason.message : 'Could not generate the session.');
        } finally {
            setBusy(false);
        }
    };

    const start = async () => {
        if (!preview) return;
        setBusy(true);
        try {
            if (template) {
                const saved = await programs.get(template.id);
                const workoutInput = saved && templateWorkoutInput(saved, preview);
                if (!workoutInput?.exercises.length) { setError('This session has no available exercise.'); return; }
                // The previewed order is the plan's priority, so setup does not regroup it by equipment on its own.
                navigate('/workout/setup', {state: {workoutInput, keepOriginalOrder: true}});
                return;
            }
            navigate('/workout/setup', {state: {workoutInput: generatedSessionWorkoutInput(preview)}});
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : 'Could not start the session.');
        } finally {
            setBusy(false);
        }
    };

    const save = async () => {
        if (!preview) return;
        setBusy(true);
        try {
            const created = await programs.createGenerated(preview);
            navigate(`/programs/${created.id}`);
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : 'Could not save the session.');
            setBusy(false);
        }
    };

    const withExercises = (program: GeneratedProgram, nextExercises: GeneratedExercise[], explanation: Partial<GeneratedProgram['explanation']>): GeneratedProgram => {
        const currentDay = program.days[0];
        const nextDay = {...currentDay, exercises: nextExercises, duration: quickSessionDuration(nextExercises, currentDay.targetDurationMinutes, program.explanation.normalizedInput.exerciseTimingProfiles, {warmupSeconds: currentDay.duration.warmup, restSeconds: program.sessionRestSeconds})};
        const nextProgram = {...program, days: [nextDay], explanation: {...program.explanation, ...explanation}, identityHash: ''};
        nextProgram.identityHash = stableHash(JSON.stringify(nextProgram));
        return nextProgram;
    };
    const withExercise = (program: GeneratedProgram, index: number, nextExercise: GeneratedExercise): GeneratedProgram => {
        const current = program.days[0].exercises[index];
        const nextExercises = program.days[0].exercises.map((entry, entryIndex) => entryIndex === index ? nextExercise : entry);
        return withExercises(program, nextExercises, {selections: program.explanation.selections.map((selection) => selection.exerciseId === current.exerciseId ? {...selection, exerciseId: nextExercise.exerciseId, reasons: nextExercise.reasons} : selection)});
    };
    const showExercise = (index: number, nextExercise: GeneratedExercise) => setPreview((program) => program && withExercise(program, index, nextExercise));

    // Rest and hold times belong to the saved plan, so the choice is still there next time.
    const changeTemplateSeconds = async (prescriptionId: string, change: {restSeconds: number} | {holdSeconds: number}) => {
        if (!template) return;
        setError('');
        try {
            await programs.updatePrescription(prescriptionId, change);
            setSavedTemplate(await programs.get(template.id));
            setPreview((program) => {
                const index = program?.days[0].exercises.findIndex((entry) => entry.prescription.id === prescriptionId) ?? -1;
                if (!program || index < 0) return program;
                const exercise = program.days[0].exercises[index];
                return withExercise(program, index, {...exercise, prescription: {...exercise.prescription, ...change}});
            });
        } catch {
            recordDiagnostic({level: 'error', subsystem: 'UI', code: 'TEMPLATE_SESSION_FAILED', safeMessage: 'Ready-made session time could not be saved.'});
            setError('The change was not saved. Try again.');
        }
    };

    // Why the area's own rules refuse this exercise in this slot, if they do.
    const refusalFor = (index: number, replacement: LibraryExercise): string | undefined => {
        if (!preview) return undefined;
        const exercises = preview.days[0].exercises;
        const current = exercises[index];
        if (!matchesQuickSessionZone(replacement, zone) || !hasAvailableEquipment(replacement, equipment) || !isSelectionEligible(replacement)) {
            return `This exercise does not match ${QUICK_SESSION_ZONES.find((entry) => entry.value === zone)?.label.toLowerCase() ?? 'the selected area'} training with the available equipment.`;
        }
        if (zone !== 'lower-back-mixed') return undefined;
        if (current.primaryMuscles.includes('lower back') && !replacement.primaryMuscles.includes('lower back') && !exercises.some((entry, entryIndex) => entryIndex !== index && entry.primaryMuscles.includes('lower back'))) {
            return 'Keep at least one exercise that directly targets lower back. Choose a direct alternative for this slot.';
        }
        const currentDetails = libraryExercises.find(entry => entry.id === current.exerciseId);
        if (currentDetails && isReviewedSecondaryLowerBack(currentDetails) && !isReviewedSecondaryLowerBack(replacement) && !exercises.some((entry, entryIndex) => entryIndex !== index && libraryExercises.some(candidate => candidate.id === entry.exerciseId && isReviewedSecondaryLowerBack(candidate)))) {
            return 'Keep at least one reviewed movement where lower back works secondarily. Choose another secondary alternative for this slot.';
        }
        return undefined;
    };

    const replaceExercise = async (index: number, replacement: LibraryExercise, blockedId?: string) => {
        if (!preview) return;
        const currentDay = preview.days[0];
        const existingIds = new Set(currentDay.exercises.map((entry) => entry.exerciseId));
        if (existingIds.has(replacement.id)) return;
        if (template) {
            const row = templateRows.find((entry) => entry.exerciseId === replacement.id);
            if (!row || !savedTemplate || !templateAlternatives(template, savedTemplate, [replacement], existingIds, {equipment}).length) {
                setError('Only an available exercise of this plan can be used here.');
                setReplaceIndex(null);
                return;
            }
            showExercise(index, templateExercise(row, replacement, templateReplacementSets(template, row, currentDay.exercises[index].prescription.workingSets)));
            setReplaceIndex(null);
            return;
        }
        const refusal = refusalFor(index, replacement);
        if (refusal) {
            setError(refusal);
            setReplaceIndex(null);
            return;
        }
        const current = currentDay.exercises[index];
        const replacementBase = {
            ...current,
            exerciseId: replacement.id,
            exerciseName: replacement.name,
            movementPattern: replacement.movementPattern,
            primaryMuscles: [...replacement.primaryMuscles],
            equipmentTags: [...replacement.equipmentTags],
            requiredEquipmentStations: replacement.requiredEquipmentStations ? [...replacement.requiredEquipmentStations] : undefined,
            primaryEquipmentStation: replacement.primaryEquipmentStation,
            accessDifficulty: replacement.accessDifficulty,
            requiredStationCount: replacement.requiredStationCount,
            alternativeExerciseIds: [],
            reasons: ['Manually selected from the local exercise alternatives.'],
        };
        const nextSelectedIds = new Set(currentDay.exercises.filter((_, entryIndex) => entryIndex !== index).map((entry) => entry.exerciseId));
        nextSelectedIds.add(replacement.id);
        const nextExercise = {...replacementBase, alternativeExerciseIds: quickSessionReplacementCandidates(libraryExercises, zone, equipment, nextSelectedIds, replacementBase).filter((entry) => entry.id !== blockedId).slice(0, 3).map((entry) => entry.id)};
        showExercise(index, nextExercise);
        const history = await workout.exerciseHistoryList(replacement.id, undefined, 3);
        setLoadAdvice((advice) => ({...advice, [replacement.id]: recommendExerciseLoad({
            repsMin: nextExercise.prescription.repsMin,
            repsMax: nextExercise.prescription.repsMax,
            targetRir: nextExercise.prescription.targetRir,
            history,
        })}));
        setReplaceIndex(null);
    };

    const toggleFavourite = async (exercise: LibraryExercise) => {
        const favourite = !exercise.favourite;
        await catalog.updatePreference(exercise.id, {favourite});
        setLibraryExercises((current) => current
            .map((entry) => entry.id === exercise.id ? {...entry, favourite} : entry)
            .sort((a, b) => Number(b.favourite) - Number(a.favourite) || a.name.localeCompare(b.name)));
    };

    const movePreviewExercise = (index: number, direction: -1 | 1) => {
        if (!preview) return;
        const targetIndex = index + direction;
        const exercises = [...preview.days[0].exercises];
        if (targetIndex < 0 || targetIndex >= exercises.length) return;
        [exercises[index], exercises[targetIndex]] = [exercises[targetIndex], exercises[index]];
        const nextProgram = {...preview, days: [{...preview.days[0], exercises}], identityHash: ''};
        nextProgram.identityHash = stableHash(JSON.stringify(nextProgram));
        setPreview(nextProgram);
    };

    const replacementsFor = (index: number): LibraryExercise[] => {
        if (!preview) return [];
        const current = preview.days[0].exercises[index];
        const selectedIds = new Set(preview.days[0].exercises.map((entry) => entry.exerciseId));
        if (template) return savedTemplate ? templateAlternatives(template, savedTemplate, libraryExercises, selectedIds, {equipment}) : [];
        return quickSessionReplacementCandidates(libraryExercises, zone, equipment, selectedIds, current, 40);
    };

    const preferenceFailed = () => {
        setError('Could not save this choice. Try again.');
        recordDiagnostic({level: 'error', subsystem: 'UI', code: 'CATALOG_PREFERENCE_SAVE_FAILED', safeMessage: 'Generator exercise preference save failed.'});
    };

    // Only the refused exercise changes: the rest of the previewed session and its order stay.
    const markNeverSuggest = async (exercise: LibraryExercise) => {
        const generation = generationRef.current;
        setBusy(true);
        setError('');
        try {
            await catalog.updatePreference(exercise.id, {neverSuggest: true});
            setLibraryExercises((current) => current.filter((entry) => entry.id !== exercise.id));
            const exercises = preview?.days[0].exercises ?? [];
            const index = exercises.findIndex((entry) => entry.exerciseId === exercise.id);
            const replacement = index < 0 ? undefined : replacementsFor(index).find((entry) => Boolean(template) || !refusalFor(index, entry));
            const removed = index >= 0 && !replacement && exercises.length > 1;
            const outcome = index < 0 || replacement ? '' : removed ? '. No replacement was found, so it was removed.' : '. No replacement was found, so this session keeps it.';
            setBlocked({exercise, generation, previous: index < 0 ? undefined : preview, message: `${exercise.name} won't be suggested again${outcome}`});
            if (removed) setPreview((program) => program && withExercises(program, program.days[0].exercises.filter((entry) => entry.exerciseId !== exercise.id), {selections: program.explanation.selections.filter((entry) => entry.exerciseId !== exercise.id)}));
            if (replacement) await replaceExercise(index, replacement, exercise.id);
            // A plan lists what it leaves out: this one is refused, not left out to fit the time.
            if (template && (removed || replacement)) setPreview((program) => program && withExercises(program, program.days[0].exercises, {exclusions: [...program.explanation.exclusions, {exerciseId: exercise.id, role: 'accessory', reasonCode: 'UNAVAILABLE', reason: 'Blocked by you or equipment not available.'}]}));
        } catch {
            preferenceFailed();
        } finally {
            setBusy(false);
        }
    };

    const undoNeverSuggest = async () => {
        if (!blocked) return;
        const {exercise, previous, generation} = blocked;
        setBlocked(undefined);
        try {
            await catalog.updatePreference(exercise.id, {neverSuggest: false, favourite: exercise.favourite});
            setLibraryExercises((current) => [...current.filter((entry) => entry.id !== exercise.id), exercise]
                .sort((a, b) => Number(b.favourite) - Number(a.favourite) || a.name.localeCompare(b.name)));
            // A session rebuilt or discarded since then is the newer wish: only the preference comes back.
            if (previous && generationRef.current === generation) setPreview((current) => current && previous);
        } catch {
            preferenceFailed();
        }
    };

    const replacementOptions = replaceIndex === null ? [] : replacementsFor(replaceIndex);
    const normalizedReplacementSearch = replacementSearch.trim().toLowerCase();
    const visibleReplacementOptions = normalizedReplacementSearch
        ? replacementOptions.filter((entry) => [entry.name, ...entry.primaryMuscles, ...entry.equipmentTags].join(' ').toLowerCase().includes(normalizedReplacementSearch))
        : replacementOptions;
    const templateNames = (ids: string[]) => templateRows.filter((row) => ids.includes(row.exerciseId)).map((row) => row.exerciseNameSnapshot).join(', ');
    const unavailableIds = preview?.explanation.exclusions.map((entry) => entry.exerciseId) ?? [];
    const shownIds = preview?.days[0].exercises.map((entry) => entry.exerciseId) ?? [];
    const leftOutForTime = templateNames(templateRows.map((row) => row.exerciseId).filter((id) => !shownIds.includes(id) && !unavailableIds.includes(id)));
    const unavailable = templateNames(unavailableIds);

    return <Stack spacing={2}>
        <Paper sx={{overflow: 'hidden', borderRadius: '24px', bgcolor: '#15181B'}}>
            <Box sx={{p: {xs: 2, sm: 3}, borderBottom: '1px solid', borderColor: 'divider'}}>
                <Stack direction="row" justifyContent="space-between" alignItems="flex-start" gap={2}>
                    <Box><Typography variant="overline" color="primary.main" fontWeight={850}>QUICK SESSION</Typography><Typography variant="h5" component="h2">Build a single session</Typography><Typography color="text.secondary" sx={{mt: 0.5, maxWidth: 620}}>A session built around your time and equipment. Recovery is included.</Typography></Box>
                    <Box sx={{width: 52, height: 52, borderRadius: '18px', display: {xs: 'none', sm: 'grid'}, placeItems: 'center', bgcolor: 'rgba(200,243,107,.12)', color: 'primary.main'}}><FitnessCenter/></Box>
                </Stack>
                <Box sx={{display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 2, mt: 3}}>
                    <FormControl fullWidth sx={{gridColumn: '1 / -1'}}><InputLabel id="quick-zone">Body area</InputLabel><Select labelId="quick-zone" label="Body area" value={templateId ?? zone} onChange={(event) => { const selected = event.target.value; setError(''); if (PROGRAM_TEMPLATES.some((entry) => entry.id === selected)) { setTemplateId(selected); setPreview(undefined); return; } setTemplateId(undefined); const next = selected as QuickSessionZone; setZone(next); if (next === 'lower-back' && duration > LOWER_BACK_MAX_DURATION_MINUTES) setDuration(LOWER_BACK_MAX_DURATION_MINUTES); if (next === 'lower-back-mixed' && duration > MIXED_LOWER_BACK_MAX_DURATION_MINUTES) setDuration(MIXED_LOWER_BACK_MAX_DURATION_MINUTES); setPreview(undefined); }}>{bodyAreaOptions.map((entry) => <MenuItem key={entry.value} value={entry.value}>{entry.label}</MenuItem>)}</Select></FormControl>
                    {template && <Typography variant="caption" color="text.secondary" sx={{gridColumn: '1 / -1'}}>{template.summary} Only the exercises of this plan are used, in its order, with its repetitions, holds, rest and notes. A shorter session means fewer exercises or sets.</Typography>}
                    {!template && <>
                    {zone === 'lower-back' && <Typography variant="caption" color="text.secondary" sx={{gridColumn:'1 / -1'}}>A short focus using exercises whose primary target is lower back. For 35–60 minutes, choose Full back.</Typography>}
                    {zone === 'lower-back-mixed' && <Typography variant="caption" color="text.secondary" sx={{gridColumn:'1 / -1'}}>Direct lower-back exercises plus a few reviewed lifts where lower back works secondarily. Squats and incidental tags are excluded; at least one direct exercise stays in the plan. Choose 15–45 minutes; for 50–60, use Full back.</Typography>}
                    <FormControl fullWidth sx={{gridColumn: '1 / -1'}}><InputLabel id="quick-goal">Training goal</InputLabel><Select labelId="quick-goal" label="Training goal" value={goal} onChange={(event) => { const next = event.target.value as SelectableGoal; setGoal(next); setSessionRestSeconds(goalRecovery[next]); setPreview(undefined); }}><MenuItem value="strength">Strength</MenuItem><MenuItem value="hypertrophy">Hypertrophy</MenuItem><MenuItem value="endurance">Endurance</MenuItem></Select></FormControl>
                    </>}
                    <FormControl fullWidth><InputLabel id="quick-duration">Duration</InputLabel><Select labelId="quick-duration" label="Duration" value={duration} onChange={(event) => { setDuration(Number(event.target.value) as ProgramDurationMinutes); setPreview(undefined); }}>{QUICK_SESSION_DURATIONS.map((minutes) => <MenuItem key={minutes} value={minutes} disabled={!template && ((zone === 'lower-back' && minutes > LOWER_BACK_MAX_DURATION_MINUTES) || (zone === 'lower-back-mixed' && minutes > MIXED_LOWER_BACK_MAX_DURATION_MINUTES))}>{minutes} minutes</MenuItem>)}</Select></FormControl>
                    <FormControl fullWidth><InputLabel id="quick-rest">Recovery between sets</InputLabel><Select labelId="quick-rest" label="Recovery between sets" value={template ? templateRest : sessionRestSeconds} onChange={(event) => { const next = event.target.value; if (template) setTemplateRest(next === 'planned' ? 'planned' : Number(next)); else setSessionRestSeconds(Number(next)); setPreview(undefined); }}>{template && <MenuItem value="planned">As planned</MenuItem>}{[30, 45, 60, 90, 120, 150, 180, 240, 300].map((seconds) => <MenuItem key={seconds} value={seconds}>{seconds < 60 ? `${seconds} sec` : `${Math.floor(seconds / 60)}${seconds % 60 ? ':30' : ':00'} min`}</MenuItem>)}</Select></FormControl>
                </Box>
            </Box>
            <Divider/>
            <Box sx={{px: {xs: 2, sm: 3}, py: 1}}>
                <Button fullWidth color="inherit" startIcon={<Tune/>} endIcon={<ExpandMore sx={{transform: advancedOpen ? 'rotate(180deg)' : 'none', transition: 'transform 180ms'}}/>} onClick={() => setAdvancedOpen((open) => !open)} sx={{justifyContent: 'space-between'}}>{template ? 'Equipment' : 'Equipment and variation'}</Button>
                <Collapse in={advancedOpen}><Stack spacing={1.5} sx={{py: 1.5}}>{!template && <TextField label="Variation seed" value={seed} onChange={(event) => setSeed(event.target.value)} helperText={`Next generation: variation ${variationNumber}. Every click creates another reproducible variation.`}/>}<Typography variant="subtitle2">Equipment available</Typography><EquipmentPreferenceHint onSelectAll={() => { changeEquipment(allEquipment); setPreview(undefined); }}/><Stack direction="row" gap={0.25} flexWrap="wrap">{allEquipment.map((item) => <FormControlLabel key={item} control={<Checkbox checked={equipment.includes(item)} onChange={(event) => { changeEquipment(event.target.checked ? [...equipment, item] : equipment.filter((value) => value !== item)); setPreview(undefined); }}/>} label={item}/>)}</Stack></Stack></Collapse>
            </Box>
            {!template && <Box sx={{px: {xs: 2, sm: 3}, pb: 2}}><Stack spacing={1.5}><Typography variant="subtitle2">Gym access</Typography><Stack direction={{xs: 'column', sm: 'row'}} gap={1.5}><FormControl fullWidth><InputLabel id="quick-gym">Gym</InputLabel><Select labelId="quick-gym" label="Gym" value={gymId} disabled={gymSaving || busy} onChange={(event) => void saveGym(event.target.value as GymLocationId)}>{GYM_LOCATIONS.map((gym) => <MenuItem key={gym.id} value={gym.id}>{gym.label}</MenuItem>)}</Select></FormControl><FormControl fullWidth><InputLabel id="quick-crowd-mode">Crowd level</InputLabel><Select labelId="quick-crowd-mode" label="Crowd level" value={crowdMode} onChange={(event) => { const next = event.target.value as CrowdMode; setCrowdMode(next); setPreview(undefined); }}><MenuItem value="auto">Automatic · local estimate</MenuItem><MenuItem value="force-quiet">Quiet · this visit</MenuItem><MenuItem value="force-busy">Busy · this visit</MenuItem></Select></FormControl></Stack><Alert severity={currentOccupancy === 'busy' ? 'warning' : 'info'}>{occupancyLabel(currentOccupancy)}. Hard-to-access and two-station exercises are {currentOccupancy === 'busy' ? 'strongly deprioritized' : currentOccupancy === 'moderate' ? 'slightly deprioritized' : 'ranked normally'}.</Alert><Typography variant="caption" color="text.secondary">Local estimate, not live occupancy. Manual crowd choices reset when you leave this generator.</Typography></Stack></Box>}
            <Box sx={{p: {xs: 2, sm: 3}, pt: 1}}><PrimaryButton fullWidth size="large" startIcon={<AutoAwesome/>} disabled={busy || gymSaving || equipment.length === 0} onClick={() => void generate()}>{busy ? 'Working…' : !preview ? 'Generate session' : template ? 'Rebuild session' : 'Generate another variation'}</PrimaryButton></Box>
        </Paper>
        {error && <Alert severity="error">{error}</Alert>}
        <Snackbar key={blocked?.exercise.id} open={Boolean(blocked)} autoHideDuration={8000} onClose={(_, reason) => { if (reason !== 'clickaway') setBlocked(undefined); }} message={blocked?.message} ContentProps={{role: 'status'}} action={<Button size="small" onClick={() => void undoNeverSuggest()}>Undo</Button>} sx={{bottom: {xs: 'calc(96px + env(safe-area-inset-bottom))', sm: 'calc(96px + env(safe-area-inset-bottom))'}}}/>
        {preview && <Stack spacing={1.5}>
            <Paper sx={{p: {xs: 2, sm: 2.5}, borderRadius: '20px', bgcolor: 'rgba(200,243,107,.06)', borderColor: 'rgba(200,243,107,.28)'}}>
                <Stack direction={{xs: 'column', sm: 'row'}} justifyContent="space-between" alignItems={{xs: 'stretch', sm: 'center'}} gap={2}><Box><Typography variant="overline" color="primary.main" fontWeight={850}>SESSION READY</Typography><Typography variant="h5" component="h2">{preview.name}</Typography><Stack direction="row" gap={0.75} flexWrap="wrap" sx={{mt: 1}}><Chip size="small" label={`${preview.days[0].exercises.length} exercises`}/><Chip size="small" label={`${preview.days[0].exercises.reduce((sum, exercise) => sum + exercise.prescription.workingSets, 0)} working sets`}/><Chip size="small" icon={<Schedule/>} label={`about ${Math.round(preview.days[0].duration.total / 60)} min`}/></Stack><Typography variant="caption" color="text.secondary" sx={{display: 'block', mt: 1}}>{template ? `Rest and about ${Math.round(preview.days[0].duration.warmup / 60)} min of warm-up included.` : 'Rest included; warm-up excluded.'}</Typography></Box><Stack direction={{xs: 'row', sm: 'column'}} gap={1}><PrimaryButton fullWidth startIcon={<PlayArrow/>} disabled={busy} onClick={() => void start()}>Start this session</PrimaryButton>{template ? <Button fullWidth variant="outlined" startIcon={<Edit/>} disabled={busy} onClick={() => navigate(`/programs/${template.id}`)}>Edit exercises</Button> : <Button fullWidth variant="outlined" startIcon={<Save/>} disabled={busy} onClick={() => void save()}>Save to My sessions</Button>}</Stack></Stack>
            </Paper>
            <Paper component="section" aria-labelledby="session-time-plan" sx={{p: 2, borderRadius: '20px'}}>
                <Typography id="session-time-plan" component="h3" variant="h6">Session time plan</Typography>
                <Typography variant="body2" color="text.secondary">{template ? 'The warm-up and the first items of the session notes come first; a short session has less time for them than a long one. ' : ''}The estimate includes your selected recovery. Exercise pace learns gradually from at least three timed sets for the same training goal; unpaused waits between sets are included. New exercises use a standard estimate.</Typography>
                <Stack direction="row" gap={0.75} flexWrap="wrap" sx={{mt: 1.5}}>
                    {preview.days[0].duration.warmup > 0 && <Chip size="small" label={`Warm-up ${Math.round(preview.days[0].duration.warmup / 60)} min`}/>}
                    <Chip size="small" label={`Work ${Math.round(preview.days[0].duration.execution / 60)} min`}/>
                    <Chip size="small" label={`Rest ${Math.round(preview.days[0].duration.rest / 60)} min`}/>
                    <Chip size="small" label={`Setup and moving ${Math.round((preview.days[0].duration.setup + preview.days[0].duration.transitions) / 60)} min`}/>
                    <Chip size="small" color="primary" label={`Estimated ${Math.round(preview.days[0].duration.total / 60)} / ${preview.days[0].targetDurationMinutes} min`}/>
                </Stack>
            </Paper>
            {template && leftOutForTime && <Alert severity="info">Left out to fit the time: {leftOutForTime}.</Alert>}
            {template && unavailable && <Alert severity="warning">Blocked by you or equipment not available: {unavailable}.</Alert>}
            {template && savedTemplate && savedTemplate.days[0].exercises.length > templateRows.length && <Alert severity="info">Exercises you added or changed in the editor are not used here. Start the saved session from My sessions to include them.</Alert>}
            {preview.days[0].exercises.map((exercise, index) => {
                const details = libraryExercises.find((entry) => entry.id === exercise.exerciseId);
                const row = templateRows.find((entry) => entry.prescriptionId === exercise.prescription.id);
                return <Card key={`${exercise.exerciseId}-${index}`} variant="outlined" sx={{overflow: 'hidden', borderRadius: '20px', bgcolor: '#15181B'}}><Stack direction={{xs: 'column', sm: 'row'}}>
                    <Box sx={{width: {xs: '100%', sm: 220}, height: {xs: 205, sm: 220}, flexShrink: 0}}><ExercisePhotos exercise={details}/></Box>
<CardContent sx={{minWidth: 0, flex: 1, p: 2}}><Stack spacing={1}><Stack direction="row" justifyContent="space-between" alignItems="flex-start" gap={1}><Box><Typography variant="overline" color="primary.main">EXERCISE {index + 1}</Typography><Typography component="h3" variant="h6">{exercise.exerciseName}</Typography>{mixed && <Chip size="small" color={exercise.primaryMuscles.includes('lower back') ? 'primary' : 'secondary'} variant="outlined" label={exercise.primaryMuscles.includes('lower back') ? 'Direct lower back' : 'Lower back secondary'} sx={{mr: 0.5}}/>}<EquipmentBadges exercise={exercise}/></Box>{details && <Stack direction="row"><IconButton aria-label={details.favourite ? `Remove ${details.name} from favourites` : `Add ${details.name} to favourites`} onClick={() => void toggleFavourite(details)}>{details.favourite ? <Favorite color="error"/> : <FavoriteBorder/>}</IconButton><IconButton color="warning" aria-label={`Never suggest ${details.name}`} disabled={busy} onClick={() => void markNeverSuggest(details)}><Block/></IconButton></Stack>}</Stack>{template ? <TemplateExerciseDetails name={exercise.exerciseName} prescription={exercise.prescription} plannedSets={row?.prescription.workingSets ?? exercise.prescription.workingSets} sessionRestSeconds={preview.sessionRestSeconds} note={row?.notes ?? ''} rating={preview.explanation.normalizedInput.contextualExerciseRatings?.find((entry) => entry.exerciseId === exercise.exerciseId)?.rating} onChange={(change) => void changeTemplateSeconds(exercise.prescription.id, change)}/> : <><Stack direction="row" gap={0.75} flexWrap="wrap"><Chip size="small" label={`${exercise.prescription.workingSets} × ${exercise.prescription.repsMin}–${exercise.prescription.repsMax}`}/><Chip size="small" variant="outlined" label={`RIR ${exercise.prescription.targetRir}`}/><Chip size="small" variant="outlined" label={`${exercise.prescription.restSeconds} s rest`}/></Stack>{loadAdvice[exercise.exerciseId] && <Box sx={{p: 1.25, borderRadius: '12px', bgcolor: 'rgba(126,161,248,.08)'}}><Stack direction="row" gap={0.75} alignItems="center" flexWrap="wrap"><Typography variant="body2" fontWeight={750}>{formatLoadRange(loadAdvice[exercise.exerciseId])}</Typography>{loadAdvice[exercise.exerciseId].status === 'recommended' && <Chip size="small" color="secondary" variant="outlined" label={`${loadAdvice[exercise.exerciseId].confidence} confidence`}/>}</Stack><Typography variant="caption" color="text.secondary">{loadAdvice[exercise.exerciseId].reason} Saved manual defaults still take priority.</Typography></Box>}<Typography variant="body2" color="text.secondary">{exercise.reasons.join(' ')}</Typography></>}<Stack direction="row" gap={0.5} alignItems="center" flexWrap="wrap"><Button variant="outlined" disabled={libraryExercises.length === 0} onClick={() => { setReplacementSearch(''); setReplaceIndex(index); }}>Replace exercise</Button><IconButton aria-label={`Move ${exercise.exerciseName} earlier`} disabled={index === 0} onClick={() => movePreviewExercise(index, -1)}><KeyboardArrowUp/></IconButton><IconButton aria-label={`Move ${exercise.exerciseName} later`} disabled={index === preview.days[0].exercises.length - 1} onClick={() => movePreviewExercise(index, 1)}><KeyboardArrowDown/></IconButton></Stack></Stack></CardContent>
                </Stack></Card>;
            })}
            <Alert severity="info">{template ? 'Weight, repetitions, rest and hold times are remembered from one session to the next. Sets left out to save time stay in the plan.' : 'Save it to My sessions to find it later from Train or Programs, then rename, reorder or edit it at any time.'}</Alert>
        </Stack>}
{preview && <Dialog open={replaceIndex !== null} onClose={() => setReplaceIndex(null)} fullWidth maxWidth="md"><DialogTitle>Replace exercise</DialogTitle><DialogContent dividers><Typography color="text.secondary" sx={{mb: 2}}>{template ? 'Only the other exercises of this plan are offered. Each keeps its own repetitions or hold, RIR, rest and note.' : 'Choose an exercise whose reviewed training focus matches the selected body area. Sets, reps and rest are kept. Blocked exercises stay excluded from future sessions. A mixed lower-back plan retains one direct lower-back exercise.'}</Typography><TextField fullWidth label="Search alternatives" value={replacementSearch} onChange={(event) => setReplacementSearch(event.target.value)} InputProps={{startAdornment: <Search sx={{mr: 1, color: 'text.secondary'}}/>}} sx={{mb: 1}}/><Typography variant="caption" color="text.secondary" sx={{display: 'block', mb: 2}}>{visibleReplacementOptions.length} compatible exercise{visibleReplacementOptions.length === 1 ? '' : 's'}</Typography>{visibleReplacementOptions.length ? <Box sx={{display: 'grid', gridTemplateColumns: {xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))'}, gap: 1.5}}>{visibleReplacementOptions.map((option) => { return <Card key={option.id} variant="outlined"><Stack direction="row" gap={1}><Box sx={{width: 96, height: 96, flexShrink: 0}}><ExercisePhotos exercise={option} compact/></Box><CardContent sx={{minWidth: 0, flex: 1}}><Stack direction="row" justifyContent="space-between" alignItems="flex-start" gap={1}><Typography fontWeight={700}>{option.name}</Typography><Stack direction="row"><Button size="small" aria-label={option.favourite ? `Remove ${option.name} from favourites` : `Add ${option.name} to favourites`} onClick={() => void toggleFavourite(option)}>{option.favourite ? <Favorite color="error"/> : <FavoriteBorder/>}</Button><Button size="small" color="warning" aria-label={`Never suggest ${option.name}`} onClick={() => void markNeverSuggest(option)}><Block/></Button></Stack></Stack>{mixed && <Chip size="small" color={option.primaryMuscles.includes('lower back') ? 'primary' : 'secondary'} variant="outlined" label={option.primaryMuscles.includes('lower back') ? 'Direct lower back' : 'Lower back secondary'}/>}<Typography variant="body2" color="text.secondary">{option.primaryMuscles.join(', ')}</Typography><EquipmentBadges exercise={option}/>{option.accessDifficulty !== 'normal' && <Chip size="small" color="warning" label={option.accessDifficulty === 'hard' ? 'Hard access' : 'Often occupied'} sx={{mt: 0.75}}/>}<Button size="small" sx={{mt: 1}} onClick={() => replaceExercise(replaceIndex ?? 0, option)}>Use this exercise</Button></CardContent></Stack></Card>; })}</Box> : <Alert severity="info">No compatible unused alternative matches this search.</Alert>}</DialogContent><DialogActions><Button onClick={() => setReplaceIndex(null)}>Cancel</Button></DialogActions></Dialog>}
    </Stack>;
}

function WeeklyProgramBuilder() {
    const navigate = useNavigate();
    const [frequency, setFrequency] = useState<2 | 3>(RELEASE_DEFAULTS.frequency);
    const [duration, setDuration] = useState<40 | 60>(RELEASE_DEFAULTS.durationMinutes);
    const [goal, setGoal] = useState<SelectableGoal>(RELEASE_DEFAULTS.goal);
    const [coreMinutes, setCoreMinutes] = useState<10 | 15>(RELEASE_DEFAULTS.coreMinutes);
    const [lowBackComfort, setLowBackComfort] = useState(true);
    const [seed, setSeed] = useState('maxgym-01');
    const [preview, setPreview] = useState<GeneratedProgram>();
    const [core, setCore] = useState<GeneratedCoreSession>();
    const [error, setError] = useState('');
    const [equipment, changeEquipment] = useEquipmentPreference(setError);
    const makeInput = (): GeneratorInput => ({frequency, durationMinutes: duration, goal, equipment, priorityMuscles: [], variation: 'moderate', blockedExerciseIds: [], blockedTags: [], favouriteExerciseIds: [], neverSuggestExerciseIds: [], stableExercises: [], coreMinutes, lowBackComfortWarmup: lowBackComfort, seed, generatorVersion: BUILD_GENERATOR_VERSION, exerciseSeedVersion: EXERCISE_SEED_VERSION, programSeedVersion: PROGRAM_SEED_VERSION});
    const generate = async () => {
        setError('');
        const candidates = await catalog.list({status: 'eligible'}) as GeneratorCandidate[];
        const generatorInput = {...makeInput(), exerciseTimingProfiles:await workout.exerciseTimingProfiles(goal)};
        const result = generateProgram(generatorInput, candidates);
        if (!result.ok) { setPreview(undefined); setError(`${result.message} ${result.exclusions.length} explained exclusion(s).`); return; }
        setPreview(result.program);
        setCore(generateCoreSession(generatorInput, candidates));
    };
    const save = async () => { if (!preview) return; const created = await programs.createGenerated(preview); navigate(`/programs/${created.id}`); };
    return <Stack spacing={2}><Card><CardContent><Stack spacing={2}><Stack direction={{xs: 'column', sm: 'row'}} gap={2}><FormControl fullWidth><InputLabel id="generator-frequency">Frequency</InputLabel><Select labelId="generator-frequency" label="Frequency" value={frequency} onChange={(event) => setFrequency(Number(event.target.value) as 2 | 3)}><MenuItem value={2}>2 days</MenuItem><MenuItem value={3}>3 days</MenuItem></Select></FormControl><FormControl fullWidth><InputLabel id="generator-duration">Duration</InputLabel><Select labelId="generator-duration" label="Duration" value={duration} onChange={(event) => setDuration(Number(event.target.value) as 40 | 60)}><MenuItem value={40}>40 minutes</MenuItem><MenuItem value={60}>60 minutes</MenuItem></Select></FormControl><FormControl fullWidth><InputLabel id="generator-goal">Goal</InputLabel><Select labelId="generator-goal" label="Goal" value={goal} onChange={(event) => setGoal(event.target.value as SelectableGoal)}><MenuItem value="strength">Strength</MenuItem><MenuItem value="hypertrophy">Hypertrophy</MenuItem><MenuItem value="endurance">Endurance</MenuItem></Select></FormControl><FormControl fullWidth><InputLabel id="generator-core">Core</InputLabel><Select labelId="generator-core" label="Core" value={coreMinutes} onChange={(event) => setCoreMinutes(Number(event.target.value) as 10 | 15)}><MenuItem value={10}>10 minutes</MenuItem><MenuItem value={15}>15 minutes</MenuItem></Select></FormControl></Stack><TextField label="Reproducible seed" value={seed} onChange={(event) => setSeed(event.target.value)} helperText={`Version ${BUILD_GENERATOR_VERSION} · seed and inputs preserved`}/><Typography variant="subtitle2">Equipment available</Typography><EquipmentPreferenceHint onSelectAll={() => changeEquipment(allEquipment)}/><Stack direction="row" gap={1} flexWrap="wrap">{allEquipment.map((item) => <FormControlLabel key={item} control={<Checkbox checked={equipment.includes(item)} onChange={(event) => changeEquipment(event.target.checked ? [...equipment, item] : equipment.filter((value) => value !== item))}/>} label={item}/>)}</Stack><FormControlLabel control={<Checkbox checked={lowBackComfort} onChange={(event) => setLowBackComfort(event.target.checked)}/>} label="Include the lower-back comfort sequence"/><PrimaryButton startIcon={<AutoAwesome/>} onClick={() => void generate()}>Generate</PrimaryButton></Stack></CardContent></Card>{error && <Alert severity="error">{error}</Alert>}{preview && <><Stack direction="row" justifyContent="space-between" alignItems="center"><Typography variant="h5">Preview · {preview.identityHash}</Typography><PrimaryButton startIcon={<Save/>} onClick={() => void save()}>Save as draft</PrimaryButton></Stack>{preview.days.map((day) => <Card key={day.name}><CardContent><Stack spacing={1}><Typography variant="h5" component="h2">{day.name}</Typography><Typography color="text.secondary">{day.emphasis} · {Math.round(day.duration.total / 60)} min</Typography><Stack direction="row" gap={1} flexWrap="wrap"><Chip label={`Warm-up ${Math.round(day.duration.warmup / 60)} min`}/><Chip label={`Ramp sets ${Math.round(day.duration.ramp / 60)} min`}/><Chip label={`Rest ${Math.round(day.duration.rest / 60)} min`}/><Chip label={`Conditioning ${Math.round(day.duration.conditioning / 60)} min`}/></Stack>{day.exercises.map((exercise) => <Stack key={exercise.exerciseId} direction={{xs: 'column', sm: 'row'}} justifyContent="space-between" gap={1} sx={{py: 1, borderTop: 1, borderColor: 'divider'}}><div><Typography fontWeight={700}>{exercise.exerciseName}</Typography><Typography variant="body2" color="text.secondary">{exercise.role} · {exercise.prescription.workingSets} × {exercise.prescription.repsMin}–{exercise.prescription.repsMax} · rest {exercise.prescription.restSeconds} s</Typography></div><Typography variant="body2" sx={{maxWidth: 430}}>{exercise.reasons.join(' ')}</Typography></Stack>)}</Stack></CardContent></Card>)}{core && <Card><CardContent><Typography variant="h5" component="h2">Core {core.targetMinutes}</Typography><Typography color="text.secondary">{core.rounds} rounds · grouped positions : {core.positionCluster} · {Math.round(core.estimatedSeconds / 60)} min</Typography><Stack direction="row" gap={1} flexWrap="wrap" sx={{mt: 1}}>{core.exercises.map((exercise) => <Chip key={exercise.exerciseId} label={exercise.name}/>)}</Stack></CardContent></Card>}<Alert severity="info">Normalized inputs, {preview.explanation.selections.length} selections and {preview.explanation.exclusions.length} explainable exclusions. No progression is applied automatically.</Alert></>}</Stack>;
}

export function GeneratorPage() {
    const navigate = useNavigate();
    const [mode, setMode] = useState<'session' | 'program'>('session');
    return <Layout title="Generator" hideNav><ScreenContainer><SectionHeader eyebrow="SESSION BUILDER" title="Workout generator"/><Typography color="text.secondary" sx={{mt: -1, mb: 2}}>Build a coherent session for today or a reusable weekly plan.</Typography><Paper sx={{p: 0.5, mb: 2, borderRadius: '16px'}}><ToggleButtonGroup exclusive value={mode} onChange={(_, next: 'session' | 'program' | null) => { if (next) setMode(next); }} fullWidth sx={{'& .MuiToggleButton-root': {border: 0, borderRadius: '12px !important', minHeight: 48}}}><ToggleButton value="session">Single session</ToggleButton><ToggleButton value="program">Weekly program</ToggleButton></ToggleButtonGroup></Paper>{mode === 'session' ? <QuickSessionBuilder/> : <WeeklyProgramBuilder/>}<Button sx={{mt: 2}} onClick={() => navigate('/programs')}>Back to programs</Button></ScreenContainer></Layout>;
}
