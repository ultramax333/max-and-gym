import type {ProgramDurationMinutes} from './types';

export interface ProgramTemplateExercise {
    exerciseId: string;
    sets: number;
    reps?: number;
    holdSeconds?: number;
    rir: number;
    restSeconds: number;
    note: string;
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
    exercises: ProgramTemplateExercise[];
}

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
    notes: [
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
    ].join('\n'),
    exercises: [
        {exerciseId: 'fedb:Barbell_Hip_Thrust', sets: 3, reps: 15, rir: 3, restSeconds: 90,
            note: 'Chin tucked, ribs down, shins vertical at the top. Knees in line with the feet. Tempo 2-1-1.'},
        {exerciseId: 'maxgym:wall-sit', sets: 5, holdSeconds: 40, rir: 4, restSeconds: 60,
            note: 'Bend the knees only 30–45°, never to a right angle. Weight on the heels, knees over the 2nd–3rd toe.'},
        {exerciseId: 'fedb:Leg_Press', sets: 3, reps: 20, rir: 4, restSeconds: 90,
            note: 'STOP AT 45° of knee bend: set the safety stop. Start light. Do not lock the knees. 3 s down, 1 s pause.'},
        {exerciseId: 'fedb:Thigh_Abductor', sets: 3, reps: 20, rir: 3, restSeconds: 60,
            note: 'Hips back in the seat, no swinging. Hold 1 s open, return in 3 s.'},
        {exerciseId: 'fedb:Romanian_Deadlift', sets: 3, reps: 12, rir: 3, restSeconds: 90,
            note: 'Knees soft (15–20°) and still. Push the hips back, bar close to the thighs, back neutral.'},
        {exerciseId: 'fedb:Dumbbell_Step_Ups', sets: 3, reps: 10, rir: 4, restSeconds: 60,
            note: 'BODYWEIGHT, no dumbbells. Low box (15 cm), 10 per leg. Push through the top heel, knee over the 2nd toe, 3 s down.'},
        {exerciseId: 'fedb:Seated_Leg_Curl', sets: 3, reps: 15, rir: 3, restSeconds: 60,
            note: 'Smooth, no swinging.'},
        {exerciseId: 'fedb:Side_Bridge', sets: 6, holdSeconds: 30, rir: 3, restSeconds: 30,
            note: 'Alternate sides each set (3 per side). Body in one straight line.'},
    ],
}];
