import 'fake-indexeddb/auto';
import React from 'react';
import Dexie from 'dexie';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {cleanup, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, Route, Routes, useLocation} from 'react-router-dom';
import {db} from '../../db/db';
import {DBContext} from '../../context/dbContext';
import {ProgramRepository} from '../../programs/ProgramRepository';
import {PROGRAM_TEMPLATES} from '../../programs/templates';
import {StartWorkoutInput} from '../../workout/types';
import {GeneratorPage} from './GeneratorPage';

function Setup() {
    const state = useLocation().state as {workoutInput: StartWorkoutInput; keepOriginalOrder?: boolean};
    return <output>{JSON.stringify(state)}</output>;
}

describe('generator, ready-made body area', () => {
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

    it('offers the same controls as other areas and starts the previewed session', async () => {
        render(<DBContext.Provider value={{db}}><MemoryRouter initialEntries={['/programs/generate']}><Routes><Route path="/programs/generate" element={<GeneratorPage/>}/><Route path="/workout/setup" element={<Setup/>}/></Routes></MemoryRouter></DBContext.Provider>);
        await userEvent.click(screen.getByLabelText('Body area'));
        await userEvent.click(screen.getByRole('option', {name: 'Knee'}));
        expect(screen.queryByLabelText('Training goal')).not.toBeInTheDocument();
        expect(screen.getByLabelText('Recovery between sets')).toHaveTextContent('As planned');
        await userEvent.click(screen.getByLabelText('Duration'));
        await userEvent.click(screen.getByRole('option', {name: '15 minutes'}));
        await userEvent.click(screen.getByRole('button', {name: 'Generate session'}));

        expect(await screen.findByRole('heading', {name: 'Hip Thrust · Knee'}, {timeout: 10000})).toBeInTheDocument();
        expect(screen.getByRole('heading', {name: 'Wall Sit · Knee'})).toBeInTheDocument();
        expect(screen.getByText(/Left out to fit the time:/)).toBeInTheDocument();
        expect(screen.queryByRole('button', {name: 'Save to My sessions'})).not.toBeInTheDocument();
        expect(screen.getByRole('button', {name: 'Add Wall Sit · Knee to favourites'})).toBeInTheDocument();
        expect(screen.getByRole('button', {name: 'Never suggest Wall Sit · Knee'})).toBeInTheDocument();

        await userEvent.click(screen.getByRole('button', {name: 'More hold for Wall Sit · Knee'}));
        await waitFor(async () => expect((await new ProgramRepository(db).get(template.id))!.days[0].exercises[1].prescription.holdSeconds).toBe(45));
        expect(await screen.findByText('Hold 45 s')).toBeInTheDocument();

        // Replacements come from the plan only.
        await userEvent.click(screen.getAllByRole('button', {name: 'Replace exercise'})[0]);
        const dialog = screen.getByRole('dialog');
        expect(within(dialog).getByText('6 compatible exercises')).toBeInTheDocument();
        await userEvent.click(within(dialog).getAllByRole('button', {name: 'Use this exercise'})[0]);
        expect(await screen.findByRole('heading', {name: 'Leg Press · Knee (stop at 45°)'})).toBeInTheDocument();
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

        await userEvent.click(screen.getByRole('button', {name: 'Move Wall Sit · Knee earlier'}));
        await userEvent.click(screen.getByRole('button', {name: 'Start this session'}));
        const state = JSON.parse((await screen.findByRole('status')).textContent!) as {workoutInput: StartWorkoutInput; keepOriginalOrder: boolean};
        expect(state.keepOriginalOrder).toBe(true);
        expect(state.workoutInput.exercises.map((entry) => entry.exerciseId)).toEqual(['maxgym:wall-sit', 'maxgym:knee-leg-press']);
        expect(state.workoutInput.exercises[0].holdSeconds).toBe(45);
        expect(state.workoutInput.trainingContext).toEqual({zone: 'knee', goal: 'plan'});
    }, 30000);
});
