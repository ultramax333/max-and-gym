import type {ProgramDurationMinutes} from './types';

export interface ProgramTemplateExercise {
    exerciseId: string;
    sets: number;
    reps?: number;
    holdSeconds?: number;
    rir: number;
    restSeconds: number;
    note: string;
    /** What the first version saved, so an untouched saved copy can be brought up to date. */
    previous?: {exerciseId: string; note: string};
}

export interface ProgramTemplate {
    id: string;
    /** Shown in the generator's body-area list. */
    areaLabel: string;
    name: string;
    summary: string;
    dayName: string;
    emphasis: string;
    durationMinutes: ProgramDurationMinutes;
    warmupSeconds: number;
    notes: string;
    previousNotes?: string;
    exercises: ProgramTemplateExercise[];
}

const KNEE_PHASE_1_FIRST_NOTES = [
    'WARM-UP (8–10 min)',
    '• Bike 5 min, high saddle, low resistance',
    '• Bodyweight glute bridge 1 × 15',
    '• Band monster walk 2 × 10 steps each way',
    '• Quad squeeze 5 × 5 s',
    '• One light set before the first exercise',
    '',
    'PAIN RULE (0–10)',
    '• Up to 3 during and after is acceptable',
    '• Above 3: shorten the range, then lighten, then skip',
    '• Worse the next morning: make the next session about 30 % lighter',
    '• Stop and get medical advice for swelling, locking, giving way, night pain, or pain after a blow or twist',
    '',
    'AFTER (stretches)',
    '• Quadriceps 3 × 30 s, stop if the kneecap hurts',
    '• Hamstrings 3 × 30 s; calves 2 × 30 s straight and bent knee',
    '• Outer thigh and glutes 1–2 min',
].join('\n');

const KNEE_PHASE_1_NOTES = [
    KNEE_PHASE_1_FIRST_NOTES,
    '',
    'MORE ON PAIN AND CLICKS',
    '• Pain after the session should settle within an hour; no progression after a bad day',
    '• A painless click is fine; if a click hurts, change the range so it does not happen',
    '',
    'POSTURE (standing and foot-supported work)',
    '• Knee over the 2nd–3rd toe, going down and coming up',
    '• Weight on heel and both sides of the forefoot, toes turned out 10–20°',
    '• Pelvis level on one leg, trunk braced, back neutral',
    '• Hips back, trunk slightly forward, heels down',
    '• Down in 3 s, no bouncing, never snap the knees straight',
    '',
    'LOAD',
    '• Never go to failure on knee exercises',
    '• Change one thing at a time: load, range, sets or frequency',
    '',
    'AVOID FOR NOW',
    '• Deep squats, lunges, split squats, hack and sissy squats',
    '• Full-range leg extension',
    '• Jumps and burpees; downhill running and loaded stairs',
].join('\n');

const first = (exerciseId: string, note: string) => ({exerciseId, note});

// This repository is public: keep templates generic, with no personal or diagnostic information.
export const PROGRAM_TEMPLATES: ProgramTemplate[] = [{
    id: 'template-knee-friendly-legs-1',
    areaLabel: 'Knee',
    name: 'Knee-friendly legs · Phase 1',
    summary: 'Hips first, quadriceps in a short range. Up to 3 times a week, at least 48 hours apart.',
    dayName: 'Legs',
    emphasis: 'Hips and short-range knee work',
    durationMinutes: 60,
    warmupSeconds: 600,
    notes: KNEE_PHASE_1_NOTES,
    previousNotes: KNEE_PHASE_1_FIRST_NOTES,
    exercises: [
        {exerciseId: 'maxgym:knee-hip-thrust', sets: 3, reps: 15, rir: 3, restSeconds: 90,
            note: 'Chin tucked, ribs down, shins vertical at the top. Knees in line with the feet, squeeze the glutes 1 s. Tempo 2-1-1. About 60–65 % of your max, 3 reps in reserve.',
            previous: first('fedb:Barbell_Hip_Thrust', 'Chin tucked, ribs down, shins vertical at the top. Knees in line with the feet. Tempo 2-1-1.')},
        {exerciseId: 'maxgym:wall-sit', sets: 5, holdSeconds: 40, rir: 4, restSeconds: 60,
            note: 'Back flat, feet 40–50 cm from the wall. Bend the knees only 30–45°, never to a right angle. Weight on the heels, knees over the 2nd–3rd toe.',
            previous: first('maxgym:wall-sit', 'Bend the knees only 30–45°, never to a right angle. Weight on the heels, knees over the 2nd–3rd toe.')},
        {exerciseId: 'maxgym:knee-leg-press', sets: 3, reps: 20, rir: 4, restSeconds: 90,
            note: 'STOP AT 45° of knee bend: set the safety stop. Feet hip-width and high, lower back flat, buttocks down. 3 s down, 1 s pause, do not lock. 40–50 % of your max in this short range, 4 reps in reserve.',
            previous: first('fedb:Leg_Press', 'STOP AT 45° of knee bend: set the safety stop. Start light. Do not lock the knees. 3 s down, 1 s pause.')},
        {exerciseId: 'maxgym:knee-hip-abductor', sets: 3, reps: 20, rir: 3, restSeconds: 60,
            note: 'Hips back in the seat, no swinging. Hold 1 s open, return in 3 s. 2–3 reps in reserve.',
            previous: first('fedb:Thigh_Abductor', 'Hips back in the seat, no swinging. Hold 1 s open, return in 3 s.')},
        {exerciseId: 'maxgym:knee-romanian-deadlift', sets: 3, reps: 12, rir: 3, restSeconds: 90,
            note: 'Knees soft (15–20°) and still. Push the hips back, bar close to the thighs, back neutral. 3 s down, 2 s up. About 55–60 % of your max, 3 reps in reserve.',
            previous: first('fedb:Romanian_Deadlift', 'Knees soft (15–20°) and still. Push the hips back, bar close to the thighs, back neutral.')},
        {exerciseId: 'maxgym:knee-step-up', sets: 3, reps: 10, rir: 4, restSeconds: 60,
            note: 'BODYWEIGHT, no weights. 15 cm box, 10 per leg. Whole foot on the box, push through the top heel, no push from the bottom leg. Pelvis level, knee over the 2nd toe, 3 s down.',
            previous: first('fedb:Dumbbell_Step_Ups', 'BODYWEIGHT, no dumbbells. Low box (15 cm), 10 per leg. Push through the top heel, knee over the 2nd toe, 3 s down.')},
        {exerciseId: 'maxgym:knee-leg-curl', sets: 3, reps: 15, rir: 3, restSeconds: 60,
            note: 'Smooth, no swinging. 2–3 reps in reserve.',
            previous: first('fedb:Seated_Leg_Curl', 'Smooth, no swinging.')},
        {exerciseId: 'maxgym:knee-side-bridge', sets: 6, holdSeconds: 30, rir: 3, restSeconds: 30,
            note: 'Alternate sides each set (3 per side). Body in one straight line.',
            previous: first('fedb:Side_Bridge', 'Alternate sides each set (3 per side). Body in one straight line.')},
    ],
}];
