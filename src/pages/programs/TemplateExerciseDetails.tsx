import React from 'react';
import {Chip, IconButton, Stack, Typography} from '@mui/material';
import {Add, Remove} from '@mui/icons-material';
import {ExercisePrescriptionRecord} from '../../programs/types';

function SecondsStepper({label, exercise, seconds, step, onChange}: {label: string; exercise: string; seconds: number; step: number; onChange: (next: number) => void}) {
    return <Stack direction="row" alignItems="center" gap={0.5}>
        <IconButton aria-label={`Less ${label.toLowerCase()} for ${exercise}`} disabled={seconds <= step} onClick={() => onChange(seconds - step)} sx={{width: 48, height: 48}}><Remove fontSize="small"/></IconButton>
        <Typography variant="body2" sx={{minWidth: 88, textAlign: 'center', fontVariantNumeric: 'tabular-nums'}}>{label} {seconds} s</Typography>
        <IconButton aria-label={`More ${label.toLowerCase()} for ${exercise}`} onClick={() => onChange(seconds + step)} sx={{width: 48, height: 48}}><Add fontSize="small"/></IconButton>
    </Stack>;
}

interface Props {
    name: string;
    /** Prescription of this session: its set count may be lower than the plan's. */
    prescription: ExercisePrescriptionRecord;
    plannedSets: number;
    sessionRestSeconds?: number;
    note: string;
    rating?: number;
    onChange: (change: {restSeconds: number} | {holdSeconds: number}) => void;
}

/** Preview of an exercise from a ready-made plan: its planned values, with rest and hold times to adjust. */
export function TemplateExerciseDetails({name, prescription, plannedSets, sessionRestSeconds, note, rating, onChange}: Props) {
    const {workingSets, repsMin, repsMax, holdSeconds, restSeconds, targetRir, loadReferenceKg} = prescription;
    const reps = repsMin === repsMax ? `${repsMin}` : `${repsMin}–${repsMax}`;
    return <>
        <Stack direction="row" gap={0.75} flexWrap="wrap">
            <Chip size="small" label={holdSeconds ? `${workingSets} × ${holdSeconds} s hold` : `${workingSets} × ${reps}`}/>
            {workingSets < plannedSets && <Chip size="small" color="secondary" variant="outlined" label={`${workingSets} of ${plannedSets} planned sets`}/>}
            <Chip size="small" variant="outlined" label={`RIR ${targetRir}`}/>
            <Chip size="small" variant="outlined" label={`${sessionRestSeconds ?? restSeconds} s rest`}/>
            {loadReferenceKg > 0 && <Chip size="small" variant="outlined" label={`${loadReferenceKg} kg`}/>}
            {rating !== undefined && <Chip size="small" variant="outlined" label={`Rated ${rating}/5`}/>}
        </Stack>
        <Stack direction="row" gap={1} flexWrap="wrap">
            {/* With a rest chosen for the whole session, this still edits the plan's own rest. */}
            <SecondsStepper label={sessionRestSeconds === undefined ? 'Rest' : 'Plan rest'} exercise={name} seconds={restSeconds} step={15} onChange={(next) => onChange({restSeconds: next})}/>
            {holdSeconds !== undefined && <SecondsStepper label="Hold" exercise={name} seconds={holdSeconds} step={5} onChange={(next) => onChange({holdSeconds: next})}/>}
        </Stack>
        <Typography variant="body2" color="text.secondary">{note}</Typography>
    </>;
}
