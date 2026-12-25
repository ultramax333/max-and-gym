import 'fake-indexeddb/auto';
import React from 'react';
import Dexie from 'dexie';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {act, cleanup, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter} from 'react-router-dom';
import {db} from '../../db/db';
import {DBContext} from '../../context/dbContext';
import {REST_TIMER_COMPLETE_EVENT} from '../../pwa/restTimerNotifications';
import {DexieWorkoutRepository} from '../../workout/DexieWorkoutRepository';
import {WorkoutApplicationService} from '../../workout/WorkoutApplicationService';
import {StartWorkoutInput} from '../../workout/types';
import {ActiveWorkoutPage} from './ActiveWorkoutPage';

const oneSet: StartWorkoutInput = {name: 'Short', exercises: [{exerciseId: 'curl', exerciseName: 'Curl', prescriptionSnapshot: '1 × 10', workingSets: 1, repsMin: 10, repsMax: 10, targetLoadKg: 10, targetRir: 2, restSeconds: 60}]};

function mount() {
    return render(<DBContext.Provider value={{db}}><MemoryRouter initialEntries={['/workout/active']}><ActiveWorkoutPage/></MemoryRouter></DBContext.Provider>);
}
// The load field is filled just after the screen appears: wait for it before acting.
const completeButton = async (load: number) => {
    await waitFor(() => expect(screen.getByRole('spinbutton', {name: 'Load'})).toHaveValue(load), {timeout: 10000});
    return screen.getByRole('button', {name: 'Complete set'});
};

describe('active workout screen', () => {
    let workouts: DexieWorkoutRepository;

    beforeEach(async () => {
        // Not in jsdom: the page and the exercise strip scroll when the exercise changes.
        Element.prototype.scrollTo = vi.fn();
        localStorage.setItem('userName', 'Default User');
        db.close();
        await Dexie.delete('weightlog');
        await db.open();
        workouts = new DexieWorkoutRepository(db);
    });

    afterEach(async () => {
        cleanup();
        vi.restoreAllMocks();
        Reflect.deleteProperty(Element.prototype, 'scrollTo');
        await new Promise((resolve) => setTimeout(resolve, 0));
        db.close();
        await Dexie.delete('weightlog');
        localStorage.clear();
    });

    it('refreshes in place when the rest ends or the app comes back', async () => {
        await workouts.startSample('refresh-start');
        const recover = vi.spyOn(WorkoutApplicationService.prototype, 'recover');
        mount();
        await completeButton(16);
        const load = screen.getByRole('spinbutton', {name: 'Load'});
        const technique = await screen.findByRole('heading', {name: 'How to move'}, {timeout: 10000});
        await userEvent.clear(load);
        await userEvent.type(load, '42');

        for (const event of [new CustomEvent(REST_TIMER_COMPLETE_EVENT), new Event('focus')]) {
            const calls = recover.mock.calls.length;
            act(() => { window.dispatchEvent(event); });
            expect(screen.queryByRole('progressbar', {name: 'Loading workout'})).not.toBeInTheDocument();
            expect(recover.mock.calls.length).toBe(calls + 1);
            await act(async () => { await recover.mock.results.at(-1)!.value; });
        }
        // Same elements as before: nothing was unmounted, so the scroll position and typed value stay.
        expect(technique).toBeInTheDocument();
        expect(load).toBeInTheDocument();
        expect(load).toHaveValue(42);
    }, 60000);

    it('drops a refresh that a user action overtook', async () => {
        await workouts.startSample('stale-start');
        const original = WorkoutApplicationService.prototype.recover;
        const recover = vi.spyOn(WorkoutApplicationService.prototype, 'recover');
        mount();
        const complete = await completeButton(16);
        let release: (() => void) | undefined;
        let finished: Promise<unknown> | undefined;
        recover.mockImplementationOnce(function (this: WorkoutApplicationService) {
            const slow = (async () => {
                const stale = await original.call(this);
                await new Promise<void>((resolve) => { release = resolve; });
                return stale;
            })();
            finished = slow;
            return slow;
        });
        act(() => { window.dispatchEvent(new Event('focus')); });
        await waitFor(() => expect(release).toBeDefined());
        await userEvent.click(complete);
        expect(await screen.findByText('1/6 sets completed', {}, {timeout: 10000})).toBeInTheDocument();

        await act(async () => { release!(); await finished; });
        expect(screen.getByText('1/6 sets completed')).toBeInTheDocument();
    }, 60000);

    it('keeps a finish button in the bottom bar once every set is done', async () => {
        await workouts.startProgramDay(oneSet, 'done-start');
        mount();
        await userEvent.click(await completeButton(10));
        await screen.findByRole('heading', {name: 'All sets are complete'}, {timeout: 10000});
        expect(screen.queryByText('REST')).not.toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', {name: 'Finish workout'}));
        const dialog = screen.getByRole('dialog', {name: 'Finish workout?'});
        expect(within(dialog).queryByText(/program will stay on this day/)).not.toBeInTheDocument();
    }, 60000);

    it('says that a program stays on its day when no set is done', async () => {
        await workouts.startProgramDay({...oneSet, programId: 'program', programDayId: 'day'}, 'program-start');
        mount();
        await completeButton(10);
        await userEvent.click(screen.getByRole('button', {name: 'Finish workout'}));
        expect(within(screen.getByRole('dialog')).getByText('No set is completed, so your program will stay on this day.')).toBeInTheDocument();
    }, 60000);

    it('shows notices above the bottom bar, in a polite status region', async () => {
        await workouts.startSample('notice-start');
        mount();
        await completeButton(16);
        const status = screen.getByRole('status');
        expect(status).toHaveStyle({position: 'fixed'});
        expect(status).toBeEmptyDOMElement();
        await userEvent.click(screen.getByRole('button', {name: 'Use 16 kg as default'}));
        await waitFor(() => expect(status).toHaveTextContent('16 kg saved as the default'), {timeout: 10000});
        await userEvent.click(screen.getByRole('button', {name: 'Do later'}));
        await waitFor(() => expect(status).toHaveTextContent('was moved to later'), {timeout: 10000});
        expect(screen.getAllByRole('status')).toHaveLength(1);
        expect(screen.queryByRole('alert', {name: /moved to later/})).not.toBeInTheDocument();
    }, 60000);
});
