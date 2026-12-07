import seed from './reviewed-exercises.json';
import ownSeed from './maxgym-exercises.json';
import {DexieDB} from '../db/db';
import {EXERCISE_SEED_VERSION} from '../config/buildIdentity';
import {CustomExerciseRecord, ExercisePreference, LibraryExercise, LibraryFilters, ReviewedExercise} from './types';
import {AlternativeOptions, selectExerciseAlternatives} from './selection';
import {inFrench} from './inFrench';
import {effectiveEquipmentTags, EquipmentStation, EQUIPMENT_STATIONS} from '../workout/equipmentStations';

const MAX_CUSTOM_IMAGE_BYTES = 5 * 1024 * 1024;
const EXERCISE_SEED_META_KEY = 'exerciseCatalogSeedVersion';
const allowedImageTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);

function normalize(value: string): string {
    return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function merge(exercise: ReviewedExercise, preference?: ExercisePreference): LibraryExercise {
    const stations = preference?.requiredEquipmentStations?.filter((station): station is EquipmentStation => Object.hasOwn(EQUIPMENT_STATIONS, station));
    const requiredEquipmentStations = stations?.length ? [...new Set(stations)] : undefined;
    const primaryEquipmentStation = preference?.primaryEquipmentStation && requiredEquipmentStations?.includes(preference.primaryEquipmentStation)
        ? preference.primaryEquipmentStation
        : requiredEquipmentStations?.[0];
    return {
        ...inFrench(exercise),
        favourite: preference?.favourite ?? false,
        effectiveNeverSuggest: exercise.neverSuggest || (preference?.neverSuggest ?? false),
        requiredEquipmentStations,
        primaryEquipmentStation,
        accessDifficulty: preference?.accessDifficulty ?? 'normal',
        requiredStationCount: preference?.requiredStationCount ?? 1,
    };
}

export class ExerciseCatalogRepository {
    constructor(private readonly db: DexieDB) {}

    async ensureSeed(): Promise<void> {
        const reviewedSeed = [...seed, ...ownSeed] as ReviewedExercise[];
        const installedVersion = await this.db.appMeta.get(EXERCISE_SEED_META_KEY);
        if (installedVersion?.value === EXERCISE_SEED_VERSION) {
            const existing = await this.db.exerciseCatalog.bulkGet(reviewedSeed.map((entry) => entry.id));
            if (existing.every(Boolean)) return;
        }

        const updatedAt = new Date().toISOString();
        await this.db.transaction('rw', [this.db.exerciseCatalog, this.db.appMeta], async () => {
            // Preferences and custom exercises live in separate tables. Replacing the
            // reviewed records therefore refreshes stale local media without touching
            // any personal training data.
            await this.db.exerciseCatalog.bulkPut(reviewedSeed);
            await this.db.appMeta.put({key: EXERCISE_SEED_META_KEY, value: EXERCISE_SEED_VERSION, updatedAt});
        });
    }

    async list(filters: LibraryFilters = {}): Promise<LibraryExercise[]> {
        await this.ensureSeed();
        const [reviewed, custom, preferences] = await Promise.all([
            this.db.exerciseCatalog.toArray(),
            this.db.customExercise.toArray(),
            this.db.exercisePreference.toArray(),
        ]);
        const preferenceMap = new Map(preferences.map((entry) => [entry.exerciseId, entry]));
        const search = normalize(filters.search ?? '');
        return [...reviewed, ...custom].map((entry) => merge(entry, preferenceMap.get(entry.id))).filter((entry) => {
            const searchable = normalize([entry.name, ...entry.aliases, ...entry.primaryMuscles, ...effectiveEquipmentTags(entry)].join(' '));
            if (search && !searchable.includes(search)) return false;
            if (filters.equipment && !effectiveEquipmentTags(entry).includes(filters.equipment)) return false;
            if (filters.muscle && !entry.primaryMuscles.includes(filters.muscle) && !(filters.includeSecondaryMuscles && entry.secondaryMuscles.includes(filters.muscle))) return false;
            if (filters.movementPattern && entry.movementPattern !== filters.movementPattern) return false;
            if (filters.position && !entry.positionTags.includes(filters.position)) return false;
            if (filters.status === 'eligible' && (!entry.generatorEligible || entry.effectiveNeverSuggest)) return false;
            if (filters.status === 'never-suggest' && !entry.effectiveNeverSuggest) return false;
            return !entry.archived;
        }).sort((a, b) => Number(b.favourite) - Number(a.favourite) || a.name.localeCompare(b.name));
    }

    async get(id: string): Promise<LibraryExercise | undefined> {
        await this.ensureSeed();
        const exercise = await this.db.exerciseCatalog.get(id) ?? await this.db.customExercise.get(id);
        if (!exercise) return undefined;
        return merge(exercise, await this.db.exercisePreference.get(id));
    }

    async alternatives(exercise: LibraryExercise, options: AlternativeOptions = {}): Promise<LibraryExercise[]> {
        const all = await this.list();
        return selectExerciseAlternatives(all, exercise, options);
    }

    async updatePreference(id: string, change: Partial<Pick<ExercisePreference, 'favourite' | 'neverSuggest' | 'requiredEquipmentStations' | 'primaryEquipmentStation' | 'accessDifficulty' | 'requiredStationCount'>>): Promise<void> {
        await this.db.transaction('rw', this.db.exercisePreference, async () => {
            const previous = await this.db.exercisePreference.get(id);
            const neverSuggest = change.neverSuggest ?? previous?.neverSuggest ?? false;
            const favourite = neverSuggest ? false : (change.favourite ?? previous?.favourite ?? false);
            const requiredEquipmentStations = change.requiredEquipmentStations ?? previous?.requiredEquipmentStations;
            const primaryEquipmentStation = change.primaryEquipmentStation ?? previous?.primaryEquipmentStation;
            await this.db.exercisePreference.put({
                ...previous,
                exerciseId: id,
                favourite,
                neverSuggest,
                requiredEquipmentStations,
                primaryEquipmentStation: primaryEquipmentStation && requiredEquipmentStations?.includes(primaryEquipmentStation) ? primaryEquipmentStation : requiredEquipmentStations?.[0],
                accessDifficulty: change.accessDifficulty ?? previous?.accessDifficulty,
                requiredStationCount: change.requiredStationCount ?? previous?.requiredStationCount,
                updatedAt: new Date().toISOString(),
        });
        });
    }

    async resetEquipmentPreference(id: string): Promise<void> {
        await this.db.transaction('rw', this.db.exercisePreference, async () => {
            const previous = await this.db.exercisePreference.get(id);
            if (!previous) return;
            const {requiredEquipmentStations: _stations, primaryEquipmentStation: _primary, accessDifficulty: _difficulty, requiredStationCount: _count, ...kept} = previous;
            void _stations; void _primary; void _difficulty; void _count;
            await this.db.exercisePreference.put({...kept, updatedAt: new Date().toISOString()});
        });
    }

    async createCustom(input: {name: string; equipment: string; primaryMuscle: string; image?: Blob}): Promise<CustomExerciseRecord> {
        if (!input.name.trim()) throw new Error('Exercise name is required.');
        if (input.image && (!allowedImageTypes.has(input.image.type) || input.image.size > MAX_CUSTOM_IMAGE_BYTES)) throw new Error('Custom image must be JPEG, PNG or WebP and under 5 MB.');
        const now = new Date().toISOString();
        const id = globalThis.crypto?.randomUUID?.() ?? `custom-${Date.now()}`;
        const record: CustomExerciseRecord = {
            id: `custom:${id}`, source: 'maxgym', sourceId: id, sourceRevision: 'local-v1',
            name: input.name.trim(), aliases: [], category: 'strength', force: 'mixed', mechanic: 'compound',
            equipmentTags: [input.equipment], primaryMuscles: [input.primaryMuscle], secondaryMuscles: [],
            movementPattern: 'accessory', positionTags: ['standing-or-supported'], transitionTags: [], impactTags: [], setupTags: [input.equipment],
            metricType: 'weight-reps', defaultRestSeconds: 75, defaultRepRange: {min: 8, max: 12}, defaultRirRange: {min: 1, max: 3},
            contentStatus: 'custom', generatorEligible: true, neverSuggest: false, archived: false,
            setupInstructions: 'Set up in a stable and comfortable position.', executionSteps: ['Move with control.', 'Stop if the movement feels unsuitable.'],
            breathingCue: 'Breathe steadily through the repetition.', commonMistakes: ['Rushing repetitions', 'Using an unstable setup'],
            sourceName: 'max&gym local exercise', sourceUrl: '', license: 'User-created', media: [],
            customImage: input.image, customImageMimeType: input.image?.type, createdAt: now, updatedAt: now,
        };
        await this.db.customExercise.add(record);
        return record;
    }
}

export {MAX_CUSTOM_IMAGE_BYTES};
