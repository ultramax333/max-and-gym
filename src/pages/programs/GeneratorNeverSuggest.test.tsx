import 'fake-indexeddb/auto';
import React from 'react';
import Dexie from 'dexie';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {cleanup, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter} from 'react-router-dom';
import {db} from '../../db/db';
import {DBContext} from '../../context/dbContext';
import {GeneratorPage} from './GeneratorPage';

const force = vi.hoisted(() => ({noReplacement: false, singleExercise: false, refusedFirst: false}));
vi.mock('../../generator/quickSession', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../generator/quickSession')>();
    return {
        ...actual,
        quickSessionReplacementCandidates: (...args: Parameters<typeof actual.quickSessionReplacementCandidates>) => {
            if (force.noReplacement) return [];
            const found = actual.quickSessionReplacementCandidates(...args);
            // A chest exercise is outside the default area, so the replacement rules refuse it.
            return force.refusedFirst ? [args[0].find((entry) => entry.primaryMuscles.includes('chest'))!, ...found] : found;
        },
        generateQuickSession: (...args: Parameters<typeof actual.generateQuickSession>) => {
            const result = actual.generateQuickSession(...args);
            if (force.singleExercise && result.ok) result.program.days[0].exercises.splice(1);
            return result;
        },
    };
});

const names = () => screen.getAllByRole('heading', {level: 3}).map((entry) => entry.textContent!).filter((entry) => entry !== 'Session time plan');
const preferences = () => db.exercisePreference.toArray();

// A text query while waiting: role queries are slow on this large screen and would starve the database work.
const idle = () => waitFor(() => expect(screen.queryByText('Working…')).not.toBeInTheDocument(), {timeout: 20000});

async function generate(): Promise<string[]> {
    render(<DBContext.Provider value={{db}}><MemoryRouter><GeneratorPage/></MemoryRouter></DBContext.Provider>);
    await userEvent.click(screen.getByRole('button', {name: 'Generate session'}));
    await screen.findByText('SESSION READY', {}, {timeout: 20000});
    await idle();
    return names();
}
async function neverSuggest(name: string): Promise<HTMLElement> {
    await userEvent.click(screen.getByRole('button', {name: `Never suggest ${name}`}));
    const message = await screen.findByText(/won't be suggested again/, {}, {timeout: 20000});
    await idle();
    return message;
}

describe('generator, never suggest', () => {
    beforeEach(async () => {
        force.noReplacement = false;
        force.singleExercise = false;
        force.refusedFirst = false;
        localStorage.setItem('userName', 'Default User');
        db.close();
        await Dexie.delete('weightlog');
        await db.open();
    });

    afterEach(async () => {
        cleanup();
        await new Promise((resolve) => setTimeout(resolve, 0));
        db.close();
        await Dexie.delete('weightlog');
        localStorage.clear();
    });

    it('replaces only that exercise, and undo restores the preference and the session', async () => {
        const before = await generate();
        expect(await neverSuggest(before[1])).toHaveTextContent(`${before[1]} won't be suggested again`);
        await waitFor(() => expect(names()[1]).not.toBe(before[1]));
        const after = names();
        expect(after).toHaveLength(before.length);
        expect(after.filter((_, index) => index !== 1)).toEqual(before.filter((_, index) => index !== 1));
        expect(await preferences()).toEqual([expect.objectContaining({neverSuggest: true})]);

        await userEvent.click(screen.getByRole('button', {name: 'Undo'}));
        await waitFor(() => expect(names()).toEqual(before));
        expect(await preferences()).toEqual([expect.objectContaining({neverSuggest: false})]);
    }, 60000);

    it('skips a candidate that the area rules would refuse', async () => {
        const before = await generate();
        force.refusedFirst = true;
        expect(await neverSuggest(before[0])).toHaveTextContent(`${before[0]} won't be suggested again`);
        await waitFor(() => expect(names()[0]).not.toBe(before[0]));
        expect(names()).toHaveLength(before.length);
        expect(screen.queryByText(/does not match/)).not.toBeInTheDocument();
    }, 60000);

    it('restores only the preference when the session was generated again', async () => {
        const before = await generate();
        await neverSuggest(before[0]);
        await userEvent.click(screen.getByRole('button', {name: 'Generate another variation'}));
        await idle();
        const regenerated = names();
        await userEvent.click(screen.getByRole('button', {name: 'Undo'}));
        await waitFor(async () => expect(await preferences()).toEqual([expect.objectContaining({neverSuggest: false})]));
        expect(names()).toEqual(regenerated);
    }, 60000);

    it('removes the exercise when nothing can take its place', async () => {
        const before = await generate();
        force.noReplacement = true;
        expect(await neverSuggest(before[1])).toHaveTextContent('No replacement was found, so it was removed.');
        expect(names()).toEqual(before.filter((_, index) => index !== 1));
        expect(screen.getByText(`${before.length - 1} exercises`)).toBeInTheDocument();
    }, 60000);

    it('keeps the session when its only exercise has no replacement', async () => {
        force.singleExercise = true;
        const before = await generate();
        force.noReplacement = true;
        expect(await neverSuggest(before[0])).toHaveTextContent('No replacement was found, so this session keeps it.');
        expect(names()).toEqual(before);
    }, 60000);

    it('swaps in another exercise of a ready-made plan and lists the refused one as blocked', async () => {
        render(<DBContext.Provider value={{db}}><MemoryRouter><GeneratorPage/></MemoryRouter></DBContext.Provider>);
        await userEvent.click(screen.getByLabelText('Body area'));
        await userEvent.click(screen.getByRole('option', {name: 'Knee'}));
        await userEvent.click(screen.getByLabelText('Duration'));
        await userEvent.click(screen.getByRole('option', {name: '15 minutes'}));
        await userEvent.click(screen.getByRole('button', {name: 'Generate session'}));
        await screen.findByText('SESSION READY', {}, {timeout: 10000});
        const before = names();
        await userEvent.click(screen.getByRole('button', {name: `Never suggest ${before[1]}`}));
        expect(await screen.findByText(`Blocked by you or equipment not available: ${before[1]}.`, {}, {timeout: 5000})).toBeInTheDocument();
        expect(names()).toHaveLength(2);
        expect(names()[0]).toBe(before[0]);
        expect(names()[1]).not.toBe(before[1]);
    }, 60000);
});
