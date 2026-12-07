import React, {useEffect, useState} from 'react';
import {Alert, Box, Button, Card, CardContent, Chip, IconButton, Paper, Stack, Typography} from '@mui/material';
import {Add, Edit, PlayArrow, Remove} from '@mui/icons-material';
import {useNavigate} from 'react-router-dom';
import {useLiveQuery} from 'dexie-react-hooks';
import {PrimaryButton} from '../../components/ui/UiPrimitives';
import {ExercisePhotos} from '../../components/ui/ExercisePhotos';
import {db} from '../../db/db';
import {recordDiagnostic} from '../../diagnostics/service';
import {ExerciseCatalogRepository} from '../../exerciseCatalog/ExerciseCatalogRepository';
import {LibraryExercise} from '../../exerciseCatalog/types';
import {ProgramRepository} from '../../programs/ProgramRepository';
import {ProgramTemplate} from '../../programs/templates';
import {programDayWorkoutInput} from '../../programs/workoutSnapshot';

const catalog = new ExerciseCatalogRepository(db);
const programs = new ProgramRepository(db);

function SecondsStepper({label, exercise, seconds, step, onChange}: {label: string; exercise: string; seconds: number; step: number; onChange: (next: number) => void}) {
    return <Stack direction="row" alignItems="center" gap={0.5}>
        <IconButton aria-label={`Less ${label.toLowerCase()} for ${exercise}`} disabled={seconds <= step} onClick={() => onChange(seconds - step)} sx={{width: 48, height: 48}}><Remove fontSize="small"/></IconButton>
        <Typography variant="body2" sx={{minWidth: 88, textAlign: 'center', fontVariantNumeric: 'tabular-nums'}}>{label} {seconds} s</Typography>
        <IconButton aria-label={`More ${label.toLowerCase()} for ${exercise}`} onClick={() => onChange(seconds + step)} sx={{width: 48, height: 48}}><Add fontSize="small"/></IconButton>
    </Stack>;
}

/** A body area with a fixed exercise list: its sets, holds and instructions are never generated. */
export function TemplateSessionPanel({template}: {template: ProgramTemplate}) {
    const navigate = useNavigate();
    const [library, setLibrary] = useState<Record<string, LibraryExercise>>({});
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    // Once the session has been started, the saved copy is the reference, including any edit made to it.
    const saved = useLiveQuery(() => programs.get(template.id), [template.id]);
    const rows = saved?.days[0]
        ? saved.days[0].exercises.map((entry) => ({exerciseId: entry.exerciseId, name: entry.exerciseNameSnapshot, sets: entry.prescription.workingSets, reps: entry.prescription.repsMin === entry.prescription.repsMax ? `${entry.prescription.repsMin}` : `${entry.prescription.repsMin}–${entry.prescription.repsMax}`, holdSeconds: entry.prescription.holdSeconds, restSeconds: entry.prescription.restSeconds, loadKg: entry.prescription.loadReferenceKg, note: entry.notes}))
        : template.exercises.map((entry) => ({exerciseId: entry.exerciseId, name: undefined, sets: entry.sets, reps: `${entry.reps ?? 1}`, holdSeconds: entry.holdSeconds, restSeconds: entry.restSeconds, loadKg: 0, note: entry.note}));
    const exerciseIds = rows.map((row) => row.exerciseId).join('|');

    useEffect(() => {
        let active = true;
        void (async () => {
            await catalog.ensureSeed();
            const found = await Promise.all(exerciseIds.split('|').map((id) => catalog.get(id)));
            if (active) setLibrary(Object.fromEntries(found.flatMap((entry) => entry ? [[entry.id, entry]] : [])));
        })().catch(() => {
            if (active) setError('Could not load these exercises. Reopen the generator to try again.');
        });
        return () => { active = false; };
    }, [exerciseIds]);

    const blocked = (exerciseId: string) => Boolean(library[exerciseId]?.effectiveNeverSuggest);
    const available = rows.filter((row) => !blocked(row.exerciseId));

    // Changing a time saves the session first, so the choice is still there next time.
    const setSeconds = async (index: number, change: {restSeconds: number} | {holdSeconds: number}) => {
        setError('');
        try {
            await catalog.ensureSeed();
            const program = await programs.addTemplate(template, (id) => catalog.get(id));
            const entry = program.days[0]?.exercises[index];
            if (entry) await programs.updatePrescription(entry.prescriptionId, change);
        } catch {
            recordDiagnostic({level: 'error', subsystem: 'UI', code: 'TEMPLATE_SESSION_FAILED', safeMessage: 'Ready-made session time could not be saved.'});
            setError('The change was not saved. Try again.');
        }
    };

    const open = async (then: 'start' | 'edit') => {
        setBusy(true);
        setError('');
        try {
            await catalog.ensureSeed();
            const program = await programs.addTemplate(template, (id) => catalog.get(id));
            if (then === 'edit') { navigate(`/programs/${program.id}`); return; }
            const day = program.days[0];
            const input = day && programDayWorkoutInput(program.name, day);
            const exercises = input?.exercises.filter((entry) => !blocked(entry.exerciseId)) ?? [];
            if (!input || !exercises.length) { setError('This session has no available exercise.'); setBusy(false); return; }
            navigate('/workout/setup', {state: {workoutInput: {...input, exercises}}});
        } catch {
            recordDiagnostic({level: 'error', subsystem: 'UI', code: 'TEMPLATE_SESSION_FAILED', safeMessage: 'Ready-made session could not be opened.'});
            setError('The session could not be opened. Nothing was changed.');
            setBusy(false);
        }
    };

    return <Stack spacing={1.5}>
        {error && <Alert severity="error">{error}</Alert>}
        <Paper sx={{p: {xs: 2, sm: 2.5}, borderRadius: '20px', bgcolor: 'rgba(200,243,107,.06)', borderColor: 'rgba(200,243,107,.28)'}}>
            <Typography variant="overline" color="primary.main" fontWeight={850}>FIXED SESSION</Typography>
            <Typography variant="h5" component="h2">{saved?.name ?? template.name}</Typography>
            <Typography variant="body2" color="text.secondary" sx={{mt: 0.5}}>{template.summary}</Typography>
            <Typography variant="caption" color="text.secondary" sx={{display: 'block', mt: 1}}>Warm-up, pain rule and stretches are shown during the workout. Weight, repetitions, rest and hold times are remembered from one session to the next.</Typography>
            <Stack direction={{xs: 'column', sm: 'row'}} gap={1} sx={{mt: 2}}>
                <PrimaryButton fullWidth startIcon={<PlayArrow/>} disabled={busy || !available.length} onClick={() => void open('start')}>Start this session</PrimaryButton>
                <Button fullWidth variant="outlined" startIcon={<Edit/>} disabled={busy} onClick={() => void open('edit')}>Edit exercises</Button>
            </Stack>
        </Paper>
        {rows.map((row, index) => {
            const details = library[row.exerciseId];
            return <Card key={`${row.exerciseId}-${index}`} variant="outlined" sx={{borderRadius: '20px', bgcolor: '#15181B'}}><Stack direction="row">
                <Box sx={{width: 96, height: 96, flexShrink: 0, m: 1.5}}><ExercisePhotos exercise={details} compact/></Box>
                <CardContent sx={{minWidth: 0, flex: 1, pl: 0}}>
                    <Typography component="h3" fontWeight={700}>{row.name ?? details?.name ?? 'Loading…'}</Typography>
                    <Stack direction="row" gap={0.75} flexWrap="wrap" sx={{my: 0.75}}>
                        <Chip size="small" label={row.holdSeconds ? `${row.sets} × ${row.holdSeconds} s hold` : `${row.sets} × ${row.reps}`}/>
                        {row.loadKg > 0 && <Chip size="small" variant="outlined" label={`${row.loadKg} kg`}/>}
                        {blocked(row.exerciseId) && <Chip size="small" color="warning" label="Blocked by you · left out"/>}
                    </Stack>
                    <Stack direction="row" gap={1} flexWrap="wrap" sx={{mb: 0.75}}>
                        <SecondsStepper label="Rest" exercise={row.name ?? details?.name ?? 'this exercise'} seconds={row.restSeconds} step={15} onChange={(next) => void setSeconds(index, {restSeconds: next})}/>
                        {row.holdSeconds !== undefined && <SecondsStepper label="Hold" exercise={row.name ?? details?.name ?? 'this exercise'} seconds={row.holdSeconds} step={5} onChange={(next) => void setSeconds(index, {holdSeconds: next})}/>}
                    </Stack>
                    <Typography variant="body2" color="text.secondary">{row.note}</Typography>
                </CardContent>
            </Stack></Card>;
        })}
    </Stack>;
}
