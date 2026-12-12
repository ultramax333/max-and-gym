import {describe, expect, it} from 'vitest';
import {EMPTY_VIDEO_FILTERS, equipmentLabel, filterLocalVideos, LOCAL_VIDEO_BACKUP_WARNING, LocalVideo, nextUnsortedVideo, parseLocalVideos, sortLocalVideos, validateLocalVideo} from './model';

const base: LocalVideo = {id: '00000000-0000-4000-8000-000000000001', assetId: '00000000-0000-4000-8000-000000000002', title: 'Synthetic class', fileName: 'synthetic.mp4', mimeType: 'video/mp4', byteSize: 10, areas: [], createdAt: '2026-11-03T10:00:00Z', updatedAt: '2026-11-03T10:00:00Z'};
describe('personal video filters', () => {
    it('keeps unclassified videos in To sort and allows a video in several areas', () => {
        const sorted = {...base, id: 'other', areas: ['abs', 'back'] as const};
        const videos: LocalVideo[] = [base, {...sorted, areas: [...sorted.areas]}];
        expect(filterLocalVideos(videos, {...EMPTY_VIDEO_FILTERS, area: 'unsorted'})).toEqual([base]);
        expect(filterLocalVideos(videos, {...EMPTY_VIDEO_FILTERS, area: 'abs'})).toHaveLength(1);
        expect(filterLocalVideos(videos, {...EMPTY_VIDEO_FILTERS, area: 'back'})).toHaveLength(1);
    });
    it('combines title, duration and subjective difficulty without inventing unrated values', () => {
        const videos = [base, {...base, title: 'Hard abs', areas: ['abs'] as 'abs'[], difficulty: 5, durationSeconds: 1200}];
        expect(filterLocalVideos(videos, {...EMPTY_VIDEO_FILTERS, difficulty: 'unrated'})).toEqual([base]);
        expect(filterLocalVideos(videos, {...EMPTY_VIDEO_FILTERS, area: 'abs', search: 'ABS', difficulty: 5, duration: 'medium'})).toHaveLength(1);
        expect(filterLocalVideos(videos, {...EMPTY_VIDEO_FILTERS, duration: 'short'})).toEqual([]);
    });
});
describe('personal video rating and equipment', () => {
    const invalid = (changes: object) => expect(() => validateLocalVideo({...base, ...changes} as LocalVideo)).toThrow('The video details are invalid.');
    it('loads older stored videos without the new fields and ignores unknown extra keys', () => {
        const stored = {...base, id: '00000000-0000-4000-8000-000000000003', assetId: '00000000-0000-4000-8000-000000000004', areas: ['abs'], difficulty: 3, futureField: true, equipment: [{kind: 'mat', futureField: 1}]};
        expect(parseLocalVideos(JSON.stringify([{...base}, stored]))).toHaveLength(2);
        expect(parseLocalVideos(JSON.stringify([{...base}]))[0]).not.toHaveProperty('rating');
    });
    it('accepts only whole ratings from 1 to 5', () => {
        [1, 5].forEach(rating => expect(() => validateLocalVideo({...base, rating})).not.toThrow());
        [0, 6, 2.5, Number.NaN, '4'].forEach(rating => invalid({rating}));
    });
    it('distinguishes not set, no equipment and listed equipment', () => {
        [undefined, [], [{kind: 'mat'}, {kind: 'dumbbells'}, {kind: 'kettlebell', weightKg: 12.5}]].forEach(equipment => expect(() => validateLocalVideo({...base, equipment} as LocalVideo)).not.toThrow());
        invalid({equipment: null});
        invalid({equipment: 'mat'});
        invalid({equipment: [null]});
        invalid({equipment: [{kind: 'treadmill'}]});
        invalid({equipment: [{kind: 'mat'}, {kind: 'mat'}]});
    });
    it('allows kilogram weights only on weight kinds, from 0.5 to 200 in steps of 0.5', () => {
        [0.5, 5, 22.5, 200].forEach(weightKg => expect(() => validateLocalVideo({...base, equipment: [{kind: 'ankle-weights', weightKg}]})).not.toThrow());
        [0, 0.25, 200.5, -5, 1.3, Number.NaN, Number.POSITIVE_INFINITY, '5'].forEach(weightKg => invalid({equipment: [{kind: 'dumbbells', weightKg}]}));
        ['mat', 'band', 'bench', 'other'].forEach(kind => invalid({equipment: [{kind, weightKg: 5}]}));
        expect(equipmentLabel({kind: 'dumbbells', weightKg: 5})).toBe('Dumbbells 5 kg');
        expect(equipmentLabel({kind: 'mat'})).toBe('Mat');
    });
    it('says that a backup saves ratings and equipment but not the files', () => {
        expect(LOCAL_VIDEO_BACKUP_WARNING).toContain('titles, body areas, ratings, difficulty and equipment, not the video files');
    });
    it('filters by rating and by equipment without treating not set as no equipment', () => {
        const liked = {...base, id: 'liked', rating: 5, equipment: [{kind: 'dumbbells' as const, weightKg: 4}]};
        const fair = {...base, id: 'fair', rating: 3, equipment: []};
        const mat = {...base, id: 'mat', equipment: [{kind: 'mat' as const}]};
        const videos = [base, liked, fair, mat];
        const ids = (changes: Partial<typeof EMPTY_VIDEO_FILTERS>) => filterLocalVideos(videos, {...EMPTY_VIDEO_FILTERS, ...changes}).map(video => video.id);
        expect(ids({rating: 'top'})).toEqual(['liked']);
        expect(ids({rating: 'unrated'})).toEqual([base.id, 'mat']);
        expect(ids({equipment: 'none'})).toEqual(['fair']);
        expect(ids({equipment: 'weights'})).toEqual(['liked']);
        expect(ids({equipment: 'unset'})).toEqual([base.id]);
        expect(ids({rating: 'top', equipment: 'weights'})).toEqual(['liked']);
    });
});
describe('personal video sorting', () => {
    const video = (title: string, changes: Partial<LocalVideo> = {}): LocalVideo => ({...base, id: title, title, ...changes});
    const titles = (videos: LocalVideo[], sort: Parameters<typeof sortLocalVideos>[1]) => sortLocalVideos(videos, sort).map(entry => entry.title);
    it('puts the newest import first by default and keeps the input untouched', () => {
        const videos = [video('Old', {createdAt: '2026-11-01T10:00:00Z'}), video('New', {createdAt: '2026-12-01T10:00:00Z'}), video('Middle', {createdAt: '2026-11-15T10:00:00Z'})];
        expect(titles(videos, 'newest')).toEqual(['New', 'Middle', 'Old']);
        expect(videos.map(entry => entry.title)).toEqual(['Old', 'New', 'Middle']);
    });
    it('sorts best rated first with unrated last, then by newest', () => {
        const videos = [video('Unrated'), video('Four', {rating: 4, createdAt: '2026-11-01T10:00:00Z'}), video('Five', {rating: 5}), video('Newer four', {rating: 4, createdAt: '2026-12-01T10:00:00Z'})];
        expect(titles(videos, 'rating')).toEqual(['Five', 'Newer four', 'Four', 'Unrated']);
    });
    it('sorts by length with unknown durations last in both directions', () => {
        const videos = [video('Unknown'), video('Long', {durationSeconds: 1800}), video('Short', {durationSeconds: 300}), video('Medium', {durationSeconds: 900})];
        expect(titles(videos, 'shortest')).toEqual(['Short', 'Medium', 'Long', 'Unknown']);
        expect(titles(videos, 'longest')).toEqual(['Long', 'Medium', 'Short', 'Unknown']);
    });
    it('sorts titles alphabetically, ignoring case and reading numbers naturally', () => {
        expect(titles([video('plank 10'), video('Abs burner'), video('Plank 2')], 'title')).toEqual(['Abs burner', 'Plank 2', 'plank 10']);
    });
});
describe('next video to sort', () => {
    const unsorted = (id: string) => ({...base, id});
    const sorted = (id: string) => ({...base, id, areas: ['abs' as const]});
    it('moves forward through unsorted videos, wraps around and skips sorted ones', () => {
        const videos = [unsorted('a'), sorted('b'), unsorted('c'), unsorted('d')];
        expect(nextUnsortedVideo(videos, 'a')?.id).toBe('c');
        expect(nextUnsortedVideo(videos, 'c')?.id).toBe('d');
        expect(nextUnsortedVideo(videos, 'd')?.id).toBe('a');
    });
    it('returns nothing when no other video is unsorted', () => {
        expect(nextUnsortedVideo([unsorted('a'), sorted('b')], 'a')).toBeUndefined();
        expect(nextUnsortedVideo([], 'a')).toBeUndefined();
    });
});
