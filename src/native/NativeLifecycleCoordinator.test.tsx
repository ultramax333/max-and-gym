import React from 'react';
import {describe, expect, it, vi} from 'vitest';
import {act, render, screen} from '@testing-library/react';
import {MemoryRouter, useLocation, useNavigationType} from 'react-router-dom';
import {DBContext} from '../context/dbContext';
import {NativeLifecycleCoordinator} from './NativeLifecycleCoordinator';
import {NATIVE_BACK_EVENT} from './nativeBackNavigation';

vi.mock('../workout/useWorkoutService', () => ({useWorkoutService: () => undefined}));

function Where() {
    return <output>{useNavigationType()} {useLocation().pathname}</output>;
}

describe('Android back without an earlier screen', () => {
    it('replaces the current entry, so that back cannot bounce between two screens', async () => {
        render(<DBContext.Provider value={{db: undefined}}><MemoryRouter initialEntries={['/programs/generate']}><NativeLifecycleCoordinator/><Where/></MemoryRouter></DBContext.Provider>);
        act(() => { window.dispatchEvent(new Event(NATIVE_BACK_EVENT)); });
        expect(await screen.findByText('REPLACE /programs')).toBeInTheDocument();
    });
});
