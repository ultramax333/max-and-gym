import 'fake-indexeddb/auto';
import React from 'react';
import Dexie from 'dexie';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {cleanup, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter} from 'react-router-dom';
import {db} from '../../db/db';
import {DBContext} from '../../context/dbContext';
import {ExerciseCatalogRepository} from '../../exerciseCatalog/ExerciseCatalogRepository';
import {ProgramRepository} from '../../programs/ProgramRepository';
import {PROGRAM_TEMPLATES} from '../../programs/templates';
import {programDayWorkoutInput} from '../../programs/workoutSnapshot';
import {DexieWorkoutRepository} from '../../workout/DexieWorkoutRepository';
import {ActiveWorkoutPage} from './ActiveWorkoutPage';

describe('active workout of a ready-made plan', () => {
    const template = PROGRAM_TEMPLATES[0];

    beforeEach(async () => {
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

    it('adds a set and offers only the other plan exercises as alternatives', async () => {
        const catalog = new ExerciseCatalogRepository(db);
        const programs = new ProgramRepository(db);
        const workouts = new DexieWorkoutRepository(db);
        const program = await programs.addTemplate(template, (id) => catalog.get(id));
        const full = programDayWorkoutInput(program.name, program.days[0]);
        await programs.updatePrescription(`${template.id}:2:prescription`, {loadReferenceKg: 60});
        const started = await workouts.startProgramDay({...full, exercises: full.exercises.slice(0, 2)}, 'start-1');

        render(<DBContext.Provider value={{db}}><MemoryRouter><ActiveWorkoutPage/></MemoryRouter></DBContext.Provider>);
        await userEvent.click(await screen.findByRole('button', {name: 'Add one set'}, {timeout: 10000}));
        await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', {name: 'Adjust plan'}));
        // Longer waits than the default: the screen is slow to settle when the whole suite runs.
        expect(await screen.findByText(/for this session only\. No other exercise changed\./, {}, {timeout: 10000})).toBeInTheDocument();
        await waitFor(async () => expect((await workouts.get(started.session.id))!.sets).toHaveLength(9), {timeout: 5000});
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument(), {timeout: 5000});

        await waitFor(() => expect(screen.getByRole('button', {name: 'Choose alternative'})).toBeEnabled());
        await userEvent.click(screen.getByRole('button', {name: 'Choose alternative'}));
        const dialog = await screen.findByRole('dialog');
        expect(within(dialog).getAllByRole('button', {name: 'Use this exercise'})).toHaveLength(6);
        await userEvent.click(within(dialog).getAllByRole('button', {name: 'Use this exercise'})[0]);
        expect(await screen.findByText(/was replaced with Leg Press/, {}, {timeout: 5000})).toBeInTheDocument();
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument(), {timeout: 5000});
        expect(screen.getByRole('heading', {level: 1, name: 'Leg Press · Knee (stop at 45°)'})).toBeInTheDocument();
        await waitFor(() => expect(screen.getByDisplayValue('60')).toBeInTheDocument());
    }, 30000);
});
