import React, {useEffect, useState} from 'react';
import {Alert, Box, Button, Card, CardContent, Chip, Paper, Stack, Typography} from '@mui/material';
import {Edit, PlayArrow} from '@mui/icons-material';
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

/** A body area with a fixed exercise list: its sets, holds and instructions are never generated. */
export function TemplateSessionPanel({template}: {template: ProgramTemplate}) {
    const navigate = useNavigate();
    const [library, setLibrary] = useState<Record<string, LibraryExercise>>({});
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    // Once the session has been started, the saved copy is the reference, including any edit made to it.
    const saved = useLiveQuery(() => programs.get(template.id), [template.id]);
    const rows = saved?.days[0]
        ? saved.days[0].exercises.map((entry) => ({exerciseId: entry.exerciseId, name: entry.exerciseNameSnapshot, sets: entry.prescription.workingSets, reps: entry.prescription.repsMin === entry.prescription.repsMax ? `${entry.prescription.repsMin}` : `${entry.prescription.repsMin}–${entry.prescription.repsMax}`, holdSeconds: entry.prescription.holdSeconds, restSeconds: entry.prescription.restSeconds, note: entry.notes}))
        : template.exercises.map((entry) => ({exerciseId: entry.exerciseId, name: undefined, sets: entry.sets, reps: `${entry.reps ?? 1}`, holdSeconds: entry.holdSeconds, restSeconds: entry.restSeconds, note: entry.note}));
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
            <Typography variant="caption" color="text.secondary" sx={{display: 'block', mt: 1}}>Warm-up, pain rule and stretches are shown during the workout. Your loads are remembered from one session to the next.</Typography>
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
                        <Chip size="small" variant="outlined" label={`${row.restSeconds} s rest`}/>
                        {blocked(row.exerciseId) && <Chip size="small" color="warning" label="Blocked by you · left out"/>}
                    </Stack>
                    <Typography variant="body2" color="text.secondary">{row.note}</Typography>
                </CardContent>
            </Stack></Card>;
        })}
    </Stack>;
}
