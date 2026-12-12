export const LOCAL_VIDEOS_META_KEY = 'localWorkoutVideos:v1';
export const LOCAL_VIDEO_BACKUP_WARNING = 'A .maxgym backup saves video titles, body areas, ratings, difficulty and equipment, not the video files. Keep the originals separately and reattach them after restoring on another device.';
export const VIDEO_AREAS = [
    {id: 'abs', label: 'Abs / core'}, {id: 'back', label: 'Back'},
    {id: 'glutes', label: 'Glutes'}, {id: 'legs', label: 'Legs'},
    {id: 'arms', label: 'Arms'}, {id: 'shoulders', label: 'Shoulders'},
    {id: 'chest', label: 'Chest'}, {id: 'full-body', label: 'Full body'},
] as const;
export type VideoArea = typeof VIDEO_AREAS[number]['id'];
export const VIDEO_EQUIPMENT_KINDS = [
    {id: 'mat', label: 'Mat', weighted: false}, {id: 'band', label: 'Resistance band', weighted: false},
    {id: 'dumbbells', label: 'Dumbbells', weighted: true}, {id: 'ankle-weights', label: 'Ankle weights', weighted: true},
    {id: 'weight-plate', label: 'Weight plate', weighted: true}, {id: 'medicine-ball', label: 'Medicine ball', weighted: true},
    {id: 'kettlebell', label: 'Kettlebell', weighted: true}, {id: 'bench', label: 'Bench', weighted: false},
    {id: 'other', label: 'Other', weighted: false},
] as const;
export type VideoEquipmentKind = typeof VIDEO_EQUIPMENT_KINDS[number]['id'];
export interface VideoEquipment {
    kind: VideoEquipmentKind;
    /** Kilograms, 0.5 to 200 in steps of 0.5; absent means any weight. */
    weightKg?: number;
}
export interface LocalVideo {
    id: string;
    assetId: string;
    title: string;
    fileName: string;
    mimeType: string;
    byteSize: number;
    durationSeconds?: number;
    areas: VideoArea[];
    difficulty?: number;
    /** The owner's own liking of the video, 1 to 5; distinct from difficulty. */
    rating?: number;
    /** Undefined: not set yet. Empty: no equipment needed. */
    equipment?: VideoEquipment[];
    createdAt: string;
    updatedAt: string;
}
export interface VideoFilters {
    area: 'all' | 'unsorted' | VideoArea;
    difficulty: 'all' | 'unrated' | number;
    duration: 'all' | 'short' | 'medium' | 'long';
    rating: 'all' | 'unrated' | 'top';
    equipment: 'all' | 'none' | 'weights' | 'unset';
    search: string;
}
export const EMPTY_VIDEO_FILTERS: VideoFilters = {area: 'all', difficulty: 'all', duration: 'all', rating: 'all', equipment: 'all', search: ''};
export const VIDEO_SORT_OPTIONS = [
    {id: 'newest', label: 'Newest first'}, {id: 'rating', label: 'Best rated'}, {id: 'shortest', label: 'Shortest'},
    {id: 'longest', label: 'Longest'}, {id: 'title', label: 'Title A-Z'},
] as const;
export type VideoSort = typeof VIDEO_SORT_OPTIONS[number]['id'];
export function isVideoId(value: string): boolean {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
export function isWeightedEquipment(kind: VideoEquipmentKind): boolean {
    return VIDEO_EQUIPMENT_KINDS.some(option => option.id === kind && option.weighted);
}
export function isValidWeightKg(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0.5 && value <= 200 && Number.isInteger(value * 2);
}
export function equipmentLabel(item: VideoEquipment): string {
    return (VIDEO_EQUIPMENT_KINDS.find(option => option.id === item.kind)?.label ?? item.kind) + (item.weightKg === undefined ? '' : ' ' + item.weightKg + ' kg');
}
function isValidEquipment(equipment: unknown): boolean {
    return Array.isArray(equipment) && equipment.length <= VIDEO_EQUIPMENT_KINDS.length
        && equipment.every(item => Boolean(item) && typeof item === 'object'
            && VIDEO_EQUIPMENT_KINDS.some(option => option.id === item.kind)
            && (item.weightKg === undefined || (isWeightedEquipment(item.kind) && isValidWeightKg(item.weightKg))))
        && new Set(equipment.map(item => item.kind)).size === equipment.length;
}
export function validateLocalVideo(video: LocalVideo): void {
    if (!video || !isVideoId(video.id ?? '') || !isVideoId(video.assetId ?? '')
        || typeof video.title !== 'string' || !video.title.trim() || video.title.length > 160
        || typeof video.fileName !== 'string' || video.fileName.length > 255
        || !['video/mp4', 'video/webm', 'video/ogg', 'video/quicktime'].includes(video.mimeType)
        || !Number.isSafeInteger(video.byteSize) || video.byteSize < 1
        || !Array.isArray(video.areas) || new Set(video.areas).size !== video.areas.length
        || video.areas.some(area => !VIDEO_AREAS.some(option => option.id === area))
        || (video.difficulty !== undefined && (!Number.isInteger(video.difficulty) || video.difficulty < 1 || video.difficulty > 5))
        || (video.rating !== undefined && (!Number.isInteger(video.rating) || video.rating < 1 || video.rating > 5))
        || (video.equipment !== undefined && !isValidEquipment(video.equipment))
        || (video.durationSeconds !== undefined && (!Number.isFinite(video.durationSeconds) || video.durationSeconds <= 0 || video.durationSeconds > 86400))
        || typeof video.createdAt !== 'string' || typeof video.updatedAt !== 'string'
        || !Number.isFinite(Date.parse(video.createdAt)) || !Number.isFinite(Date.parse(video.updatedAt))) {
        throw new Error('The video details are invalid. Existing videos have not been changed.');
    }
}
export function parseLocalVideos(value?: string): LocalVideo[] {
    if (!value) return [];
    const videos: unknown = JSON.parse(value);
    if (!Array.isArray(videos) || videos.length > 1000) throw new Error('The local video library cannot be read.');
    videos.forEach(video => validateLocalVideo(video as LocalVideo));
    if (new Set(videos.map(video => video.id)).size !== videos.length || new Set(videos.map(video => video.assetId)).size !== videos.length) {
        throw new Error('The local video library contains conflicting references.');
    }
    return videos as LocalVideo[];
}
export function filterLocalVideos<T extends LocalVideo>(videos: T[], filters: VideoFilters): T[] {
    return videos.filter(video =>
        (filters.area === 'all' || (filters.area === 'unsorted' ? !video.areas.length : video.areas.includes(filters.area)))
        && (filters.difficulty === 'all' || (filters.difficulty === 'unrated' ? video.difficulty === undefined : video.difficulty === filters.difficulty))
        && (filters.rating === 'all' || (filters.rating === 'unrated' ? video.rating === undefined : video.rating !== undefined && video.rating >= 4))
        && (filters.equipment === 'all' || (filters.equipment === 'unset' ? video.equipment === undefined
            : filters.equipment === 'none' ? video.equipment?.length === 0
                : Boolean(video.equipment?.some(item => isWeightedEquipment(item.kind)))))
        && (!filters.search.trim() || video.title.toLocaleLowerCase().includes(filters.search.trim().toLocaleLowerCase()))
        && (filters.duration === 'all' || (video.durationSeconds !== undefined
            && (filters.duration === 'short' ? video.durationSeconds <= 900 : filters.duration === 'medium' ? video.durationSeconds > 900 && video.durationSeconds <= 1800 : video.durationSeconds > 1800))));
}
export function sortLocalVideos<T extends LocalVideo>(videos: T[], sort: VideoSort): T[] {
    const newest = (a: T, b: T) => Date.parse(b.createdAt) - Date.parse(a.createdAt);
    const byTitle = (a: T, b: T) => a.title.localeCompare(b.title, undefined, {sensitivity: 'base', numeric: true});
    // Videos without the sorted value always come last.
    const byValue = (value: (video: T) => number | undefined, direction: 1 | -1) => (a: T, b: T) => {
        const first = value(a), second = value(b);
        if (first === undefined || second === undefined) return Number(first === undefined) - Number(second === undefined);
        return (first - second) * direction;
    };
    const comparators: Record<VideoSort, (a: T, b: T) => number> = {
        newest,
        rating: byValue(video => video.rating, -1),
        shortest: byValue(video => video.durationSeconds, 1),
        longest: byValue(video => video.durationSeconds, -1),
        title: byTitle,
    };
    return [...videos].sort((a, b) => comparators[sort](a, b) || newest(a, b) || byTitle(a, b));
}
export function nextUnsortedVideo<T extends LocalVideo>(videos: T[], currentId: string): T | undefined {
    const index = videos.findIndex(video => video.id === currentId);
    return [...videos.slice(index + 1), ...videos.slice(0, Math.max(index, 0))].find(video => !video.areas.length && video.id !== currentId);
}
