import 'fake-indexeddb/auto';
import React from 'react';
import Dexie from 'dexie';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {cleanup, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {ThemeProvider} from '@mui/material/styles';
import {MemoryRouter, Route, Routes, useNavigate} from 'react-router-dom';
import {DBContext} from '../../context/dbContext';
import {db} from '../../db/db';
import {LocalVideoRepository} from '../../localVideos/LocalVideoRepository';
import {LocalVideo} from '../../localVideos/model';
import {maxGymTheme} from '../../theme/maxGymTheme';
import LocalVideosPage, {LocalVideoDetailPage, LocalVideoEditorPage} from './LocalVideosPage';

const storage = vi.hoisted(() => ({blobs: new Map<string, Blob>()}));
const bars = vi.hoisted(() => ({hide: vi.fn(async () => {}), show: vi.fn(async () => {})}));
vi.mock('@capacitor/core', async importOriginal => ({...await importOriginal<typeof import('@capacitor/core')>(), SystemBars: bars}));
vi.mock('../../components/layout', () => ({default: ({children}: {children: React.ReactNode}) => <main>{children}</main>}));
vi.mock('../../diagnostics/service', () => ({recordDiagnostic: vi.fn()}));
vi.mock('../../localVideos/videoFiles', async importOriginal => ({
    ...await importOriginal<typeof import('../../localVideos/videoFiles')>(),
    inspectVideo: async () => 600,
    OpfsVideoFileStore: class {
        supported() { return true; }
        async write(id: string, file: Blob) { storage.blobs.set(id, file); }
        async read(id: string) { return storage.blobs.get(id)!; }
        async has(id: string) { return storage.blobs.has(id); }
        async remove(id: string) { storage.blobs.delete(id); }
    },
}));

const repository = () => new LocalVideoRepository(db);
let counter = 0;
function video(title: string, changes: Partial<LocalVideo> = {}): LocalVideo {
    counter++;
    const suffix = String(counter).padStart(12, '0');
    return {id: '00000000-0000-4000-8000-' + suffix, assetId: '00000000-0000-4000-9000-' + suffix, title, fileName: title + '.mp4', mimeType: 'video/mp4', byteSize: 10, areas: [], createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z', ...changes};
}
function SystemBackHost({entries, children}: {entries: string[]; children: React.ReactNode}) {
    return <MemoryRouter initialEntries={entries} initialIndex={entries.length - 1}>{children}<SystemBack/></MemoryRouter>;
}

/** Stands for the phone's system back button, which steps back in the history. */
function SystemBack() {
    const navigate = useNavigate();
    return <button type="button" onClick={() => navigate(-1)}>System back</button>;
}

function renderApp(path = '/train/local-videos', entries: string[] = [path]) {
    return render(<ThemeProvider theme={maxGymTheme}><DBContext.Provider value={{db}}><SystemBackHost entries={entries}><Routes>
        <Route path="/train/local-videos" element={<LocalVideosPage/>}/>
        <Route path="/train/local-videos/:videoId" element={<LocalVideoDetailPage/>}/>
        <Route path="/train/local-videos/:videoId/edit" element={<LocalVideoEditorPage/>}/>
    </Routes></SystemBackHost></DBContext.Provider></ThemeProvider>);
}
async function choose(label: string, option: string) {
    await userEvent.click(screen.getByRole('combobox', {name: new RegExp('^' + label)}));
    await userEvent.click(await screen.findByRole('option', {name: option}));
    await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());
}
const articleTitles = () => screen.getAllByRole('article').map(article => article.getAttribute('aria-label'));

describe('personal video library with ratings and equipment', () => {
    let plank: LocalVideo, crunches: LocalVideo, mystery: LocalVideo;
    beforeEach(async () => {
        localStorage.setItem('userName', 'Default User');
        db.close();
        await Dexie.delete('weightlog');
        await db.open();
        storage.blobs.clear();
        plank = video('Plank flow', {areas: ['abs'], rating: 4, equipment: [], durationSeconds: 600, difficulty: 3, createdAt: '2026-12-01T10:00:00Z'});
        crunches = video('Dumbbell crunches', {areas: ['abs'], rating: 2, equipment: [{kind: 'dumbbells', weightKg: 5}, {kind: 'mat'}], durationSeconds: 1200, createdAt: '2026-12-02T10:00:00Z'});
        mystery = video('Mystery class', {createdAt: '2026-12-03T10:00:00Z'});
        for (const entry of [plank, crunches, mystery]) await repository().add(entry);
    });
    afterEach(async () => {
        cleanup();
        db.close();
        await Dexie.delete('weightlog');
        localStorage.clear();
    });

    it('shows equipment chips and a tappable star rating that can be changed and cleared', async () => {
        renderApp();
        const card = await screen.findByRole('article', {name: 'Plank flow'});
        expect(within(card).getByText('No equipment')).toBeInTheDocument();
        const crunchCard = screen.getByRole('article', {name: 'Dumbbell crunches'});
        expect(within(crunchCard).getByText('Dumbbells 5 kg')).toBeInTheDocument();
        expect(within(crunchCard).getByText('Mat')).toBeInTheDocument();
        const mysteryCard = screen.getByRole('article', {name: 'Mystery class'});
        expect(within(mysteryCard).queryByText('No equipment')).not.toBeInTheDocument();
        expect(within(card).getByRole('button', {name: 'Rate Plank flow 4 stars'})).toHaveAttribute('aria-pressed', 'true');
        expect(within(card).getByRole('button', {name: 'Rate Plank flow 1 star'})).toHaveAttribute('aria-pressed', 'false');

        await userEvent.click(within(card).getByRole('button', {name: 'Rate Plank flow 5 stars'}));
        await waitFor(async () => expect((await repository().list()).find(entry => entry.id === plank.id)?.rating).toBe(5));
        await waitFor(() => expect(within(screen.getByRole('article', {name: 'Plank flow'})).getByRole('button', {name: 'Rate Plank flow 5 stars'})).toHaveAttribute('aria-pressed', 'true'));

        await userEvent.click(within(screen.getByRole('article', {name: 'Plank flow'})).getByRole('button', {name: 'Rate Plank flow 5 stars'}));
        await waitFor(async () => expect((await repository().list()).find(entry => entry.id === plank.id)?.rating).toBeUndefined());
        await waitFor(() => expect(screen.getAllByRole('button', {name: /^Rate Plank flow/}).every(star => star.getAttribute('aria-pressed') === 'false')).toBe(true));
        expect((await repository().list()).find(entry => entry.id === plank.id)?.difficulty).toBe(3);
    });

    it('lists the newest import first and re-orders with the Sort by choice', async () => {
        renderApp();
        await screen.findByRole('article', {name: 'Plank flow'});
        expect(articleTitles()).toEqual(['Mystery class', 'Dumbbell crunches', 'Plank flow']);
        await choose('Sort by', 'Best rated');
        expect(articleTitles()).toEqual(['Plank flow', 'Dumbbell crunches', 'Mystery class']);
        await choose('Sort by', 'Shortest');
        expect(articleTitles()).toEqual(['Plank flow', 'Dumbbell crunches', 'Mystery class']);
        await choose('Sort by', 'Longest');
        expect(articleTitles()).toEqual(['Dumbbell crunches', 'Plank flow', 'Mystery class']);
        await choose('Sort by', 'Title A-Z');
        expect(articleTitles()).toEqual(['Dumbbell crunches', 'Mystery class', 'Plank flow']);
    });

    it('filters by rating and by equipment', async () => {
        renderApp();
        await screen.findByRole('article', {name: 'Plank flow'});
        await userEvent.click(screen.getByRole('button', {name: 'More filters'}));
        await choose('Rating filter', '4 stars or more');
        expect(articleTitles()).toEqual(['Plank flow']);
        await choose('Rating filter', 'Not rated');
        expect(articleTitles()).toEqual(['Mystery class']);
        await choose('Rating filter', 'All ratings');
        await choose('Equipment filter', 'Needs weights');
        expect(articleTitles()).toEqual(['Dumbbell crunches']);
        await choose('Equipment filter', 'No equipment');
        expect(articleTitles()).toEqual(['Plank flow']);
        await choose('Equipment filter', 'Not set yet');
        expect(articleTitles()).toEqual(['Mystery class']);
        expect(screen.getByRole('button', {name: /Fewer filters · active/})).toBeInTheDocument();
    });

    it('imports into To sort by default and straight into a chosen body area', async () => {
        renderApp();
        await screen.findByRole('article', {name: 'Plank flow'});
        const picker = screen.getByLabelText('Choose local videos');
        await userEvent.upload(picker, new File(['synthetic'], 'Default import.mp4', {type: 'video/mp4'}));
        expect(await screen.findByText(/1 of 1 videos imported\. New videos are in To sort\./)).toBeInTheDocument();
        await choose('Body area for new videos', 'Abs / core');
        await userEvent.upload(screen.getByLabelText('Choose local videos'), [new File(['synthetic'], 'Abs one.mp4', {type: 'video/mp4'}), new File(['synthetic'], 'Abs two.mp4', {type: 'video/mp4'})]);
        expect(await screen.findByText(/2 of 2 videos imported\. New videos are in Abs \/ core\./)).toBeInTheDocument();
        const stored = await repository().list();
        expect(stored.filter(entry => entry.title.startsWith('Abs ')).map(entry => entry.areas)).toEqual([['abs'], ['abs']]);
        expect(stored.find(entry => entry.title === 'Default import')?.areas).toEqual([]);
    });

    it('shows the rating and equipment on the watch page and saves a rating there', async () => {
        renderApp('/train/local-videos/' + crunches.id);
        expect(await screen.findByRole('heading', {name: 'Dumbbell crunches'})).toBeInTheDocument();
        expect(screen.getByText('Dumbbells 5 kg')).toBeInTheDocument();
        expect(screen.getByRole('button', {name: 'Rate Dumbbell crunches 2 stars'})).toHaveAttribute('aria-pressed', 'true');
        await userEvent.click(screen.getByRole('button', {name: 'Rate Dumbbell crunches 3 stars'}));
        await waitFor(async () => expect((await repository().list()).find(entry => entry.id === crunches.id)?.rating).toBe(3));
        await waitFor(() => expect(screen.getByRole('button', {name: 'Rate Dumbbell crunches 3 stars'})).toHaveAttribute('aria-pressed', 'true'));
    });

    describe('editor', () => {
        const edit = (entry: LocalVideo) => renderApp('/train/local-videos/' + entry.id + '/edit');
        const stored = async (entry: LocalVideo) => (await repository().list()).find(item => item.id === entry.id)!;

        it('loads the saved equipment with its weights', async () => {
            edit(crunches);
            expect(await screen.findByRole('checkbox', {name: 'Dumbbells'})).toBeChecked();
            expect(screen.getByRole('checkbox', {name: 'Mat'})).toBeChecked();
            expect(screen.getByRole('checkbox', {name: 'Kettlebell'})).not.toBeChecked();
            expect(screen.getByRole('spinbutton', {name: 'Dumbbells weight (kg)'})).toHaveValue(5);
            expect(screen.queryByRole('spinbutton', {name: 'Mat weight (kg)'})).not.toBeInTheDocument();
            expect(screen.getByRole('button', {name: 'Rate Dumbbell crunches 2 stars'})).toHaveAttribute('aria-pressed', 'true');
        });

        it('saves a rating, equipment with a weight and a duration for a video that had none', async () => {
            edit(mystery);
            await screen.findByRole('heading', {name: 'Required equipment'});
            expect(screen.getByText(/could not be measured/)).toBeInTheDocument();
            expect(screen.queryByRole('checkbox', {name: 'Mat'})).not.toBeInTheDocument();
            await choose('Equipment', 'Needs equipment');
            await userEvent.click(screen.getByRole('checkbox', {name: 'Kettlebell'}));
            await userEvent.type(screen.getByRole('spinbutton', {name: 'Kettlebell weight (kg)'}), '12.5');
            await userEvent.click(screen.getByRole('checkbox', {name: 'Mat'}));
            await userEvent.click(screen.getByRole('button', {name: 'Rate Mystery class 5 stars'}));
            await userEvent.type(screen.getByLabelText('Duration (minutes)'), '12');
            await userEvent.click(screen.getByRole('button', {name: 'Save video details'}));
            await waitFor(async () => expect(await stored(mystery)).toMatchObject({rating: 5, equipment: [{kind: 'mat'}, {kind: 'kettlebell', weightKg: 12.5}], durationSeconds: 720}));
            expect(await screen.findByRole('heading', {name: 'Your videos'})).toBeInTheDocument();
        });

        it('can mark a video as needing no equipment, then as not set yet', async () => {
            edit(crunches);
            await screen.findByRole('checkbox', {name: 'Dumbbells'});
            await choose('Equipment', 'No equipment needed');
            expect(screen.queryByRole('checkbox', {name: 'Dumbbells'})).not.toBeInTheDocument();
            await userEvent.click(screen.getByRole('button', {name: 'Save video details'}));
            await waitFor(async () => expect((await stored(crunches)).equipment).toEqual([]));
            cleanup();
            edit(crunches);
            await screen.findByRole('heading', {name: 'Required equipment'});
            await choose('Equipment', 'Not set yet');
            await userEvent.click(screen.getByRole('button', {name: 'Save video details'}));
            await waitFor(async () => expect((await stored(crunches)).equipment).toBeUndefined());
        });

        it('clears a rating by tapping the same star again', async () => {
            edit(plank);
            await userEvent.click(await screen.findByRole('button', {name: 'Rate Plank flow 4 stars'}));
            expect(screen.getByRole('button', {name: 'Rate Plank flow 4 stars'})).toHaveAttribute('aria-pressed', 'false');
            await userEvent.click(screen.getByRole('button', {name: 'Save video details'}));
            await waitFor(async () => expect((await stored(plank)).rating).toBeUndefined());
        });

        it('blocks saving an out-of-range weight, an empty equipment list and an out-of-range duration', async () => {
            edit(crunches);
            const weight = await screen.findByRole('spinbutton', {name: 'Dumbbells weight (kg)'});
            const save = screen.getByRole('button', {name: 'Save video details'});
            await userEvent.clear(weight);
            await userEvent.type(weight, '0.3');
            expect(save).toBeDisabled();
            expect(screen.getByText('Enter 0.5 to 200 kg in steps of 0.5, or leave empty.')).toBeInTheDocument();
            await userEvent.clear(weight);
            expect(save).toBeEnabled();
            await userEvent.type(weight, '201');
            expect(save).toBeDisabled();
            await userEvent.clear(weight);
            await userEvent.click(screen.getByRole('checkbox', {name: 'Dumbbells'}));
            await userEvent.click(screen.getByRole('checkbox', {name: 'Mat'}));
            expect(screen.getByText('Choose at least one item, or select No equipment needed.')).toBeInTheDocument();
            expect(save).toBeDisabled();
            await userEvent.click(screen.getByRole('checkbox', {name: 'Mat'}));
            expect(save).toBeEnabled();
            await userEvent.type(screen.getByLabelText('Duration (minutes)'), '2000');
            expect(save).toBeDisabled();
            expect((await stored(crunches)).equipment).toEqual(crunches.equipment);
        });

        it('keeps an "any weight" item without a weight', async () => {
            edit(crunches);
            await userEvent.clear(await screen.findByRole('spinbutton', {name: 'Dumbbells weight (kg)'}));
            await userEvent.click(screen.getByRole('button', {name: 'Save video details'}));
            await waitFor(async () => expect((await stored(crunches)).equipment).toEqual([{kind: 'mat'}, {kind: 'dumbbells'}]));
        });

        it('saves, then opens the next unsorted video, until none are left', async () => {
            const other = video('Another class', {createdAt: '2026-12-04T10:00:00Z'});
            await repository().add(other);
            edit(mystery);
            expect(await screen.findByRole('textbox', {name: /Video title/})).toHaveValue('Mystery class');
            await userEvent.click(screen.getByRole('checkbox', {name: 'Abs / core'}));
            await userEvent.click(screen.getByRole('button', {name: 'Save and next to sort'}));
            await waitFor(() => expect(screen.getByRole('textbox', {name: /Video title/})).toHaveValue('Another class'));
            expect((await stored(mystery)).areas).toEqual(['abs']);
            expect(screen.getByRole('checkbox', {name: 'Abs / core'})).not.toBeChecked();
            expect(screen.queryByRole('button', {name: 'Save and next to sort'})).not.toBeInTheDocument();
        });

        it('does not offer Save and next when no other video is unsorted', async () => {
            edit(mystery);
            await screen.findByRole('textbox', {name: /Video title/});
            expect(screen.queryByRole('button', {name: 'Save and next to sort'})).not.toBeInTheDocument();
            expect(screen.getByRole('button', {name: 'Save video details'})).toBeInTheDocument();
        });
    });

    describe('landscape view', () => {
        beforeEach(() => {
            Object.assign(URL, {createObjectURL: vi.fn(() => 'blob:test-video'), revokeObjectURL: vi.fn()});
            storage.blobs.set(plank.assetId, new Blob(['x'.repeat(10)], {type: 'video/mp4'}));
        });
        afterEach(() => vi.restoreAllMocks());

        it('turns the player into a full-screen stage and back without reloading the video', async () => {
            renderApp('/train/local-videos/' + plank.id);
            const open = await screen.findByRole('button', {name: 'Landscape view'}, {timeout: 10000});
            const player = screen.getByLabelText('Plank flow');
            expect(screen.queryByRole('button', {name: 'Exit landscape view'})).not.toBeInTheDocument();
            await userEvent.click(open);
            const exit = await screen.findByRole('button', {name: 'Exit landscape view'}, {timeout: 10000});
            expect(screen.getByTestId('video-stage')).toHaveStyle({position: 'fixed'});
            expect(screen.getByLabelText('Plank flow')).toBe(player);
            expect(screen.queryByRole('button', {name: 'Landscape view'})).not.toBeInTheDocument();
            await userEvent.click(exit);
            expect(await screen.findByRole('button', {name: 'Landscape view'}, {timeout: 10000})).toBeInTheDocument();
            expect(screen.getByTestId('video-stage')).not.toHaveStyle({position: 'fixed'});
            expect(screen.getByLabelText('Plank flow')).toBe(player);
        }, 30000);

        it('hides the phone bars, and the exit button until the picture is touched', async () => {
            bars.hide.mockClear(); bars.show.mockClear();
            renderApp('/train/local-videos/' + plank.id);
            await userEvent.click(await screen.findByRole('button', {name: 'Landscape view'}, {timeout: 10000}));
            await screen.findByRole('button', {name: 'Exit landscape view'}, {timeout: 10000});
            expect(bars.hide).toHaveBeenCalledTimes(1);
            expect(bars.show).not.toHaveBeenCalled();
            await waitFor(() => expect(screen.queryByRole('button', {name: 'Exit landscape view'})).not.toBeInTheDocument(), {timeout: 6000});
            await userEvent.click(screen.getByLabelText('Plank flow'));
            await userEvent.click(screen.getByRole('button', {name: 'Exit landscape view'}));
            await screen.findByRole('button', {name: 'Landscape view'}, {timeout: 10000});
            expect(bars.show).toHaveBeenCalledTimes(1);
        }, 40000);

        it('leaves landscape view with the system back button without leaving the video', async () => {
            renderApp('/train/local-videos/' + plank.id, ['/train/local-videos', '/train/local-videos/' + plank.id]);
            await userEvent.click(await screen.findByRole('button', {name: 'Landscape view'}, {timeout: 10000}));
            expect(await screen.findByRole('button', {name: 'Exit landscape view'}, {timeout: 10000})).toBeInTheDocument();
            await userEvent.click(screen.getByRole('button', {name: 'System back'}));
            expect(await screen.findByRole('button', {name: 'Landscape view'}, {timeout: 10000})).toBeInTheDocument();
            expect(screen.getByTestId('video-stage')).not.toHaveStyle({position: 'fixed'});
            expect(screen.getByRole('button', {name: 'Edit details / reattach file'})).toBeInTheDocument();
            // One more step back reaches the library, never further.
            await userEvent.click(screen.getByRole('button', {name: 'System back'}));
            expect((await screen.findAllByRole('button', {name: 'Watch'}, {timeout: 10000})).length).toBeGreaterThan(0);
        }, 40000);

        it('goes back one screen from the video, to where it was opened from', async () => {
            renderApp('/train/local-videos/' + plank.id, ['/train/local-videos', '/train/local-videos/' + plank.id]);
            await userEvent.click(await screen.findByRole('button', {name: 'Go back'}));
            expect((await screen.findAllByRole('button', {name: 'Watch'}, {timeout: 10000})).length).toBeGreaterThan(0);
        }, 30000);

        it('returns from the details page to the video it was opened from', async () => {
            renderApp('/train/local-videos/' + plank.id + '/edit', ['/train/local-videos', '/train/local-videos/' + plank.id, '/train/local-videos/' + plank.id + '/edit']);
            await userEvent.click(await screen.findByRole('button', {name: 'Go back'}));
            expect(await screen.findByRole('button', {name: 'Edit details / reattach file'}, {timeout: 10000})).toBeInTheDocument();
        }, 30000);
    });
});
