import React, {useState} from 'react';
import {afterEach, vi} from 'vitest';
import {act, fireEvent, render, screen} from '@testing-library/react';
import {ThemeProvider} from '@mui/material/styles';
import {maxGymTheme} from '../../theme/maxGymTheme';
import {ExerciseRail, MetricStepper, WorkoutNotice, WorkoutProgressHeader} from './ActiveWorkoutUi';
import {ActiveWorkoutSnapshot} from '../../workout/types';

function StepperFixture() {
    const [value, setValue] = useState('0');
    return <MetricStepper label="Load" value={value} unit="kg" step={0.5} onChange={setValue}/>;
}

function RepetitionStepperFixture() {
    const [value, setValue] = useState('8');
    return <MetricStepper label="Repetitions" value={value} unit="reps" step={1} onChange={setValue}/>;
}

describe('active workout UI', () => {
    afterEach(() => {
        vi.useRealTimers();
        Reflect.deleteProperty(Element.prototype, 'scrollTo');
        Reflect.deleteProperty(window, 'matchMedia');
    });

    it('closes a notice by itself after 5 seconds', () => {
        vi.useFakeTimers();
        const onClose = vi.fn();
        render(<ThemeProvider theme={maxGymTheme}><WorkoutNotice message="12 kg saved as the default" aboveRest={false} onClose={onClose}/></ThemeProvider>);
        expect(screen.getByRole('status')).toHaveTextContent('12 kg saved as the default');
        act(() => { vi.advanceTimersByTime(4900); });
        expect(onClose).not.toHaveBeenCalled();
        act(() => { vi.advanceTimersByTime(200); });
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('scrolls only the exercise strip to the new current exercise, without animation when motion is reduced', () => {
        const scrollTo = vi.fn();
        Element.prototype.scrollTo = scrollTo;
        const exercises = ['Curl', 'Press'].map((name) => ({id: name, exerciseId: name, exerciseNameSnapshot: name}));
        const snapshot = {exercises, sets: []} as unknown as ActiveWorkoutSnapshot;
        const rail = (index: number) => <ThemeProvider theme={maxGymTheme}><ExerciseRail snapshot={snapshot} currentExercise={snapshot.exercises[index]} busy={false} onSelect={() => undefined}/></ThemeProvider>;
        const view = render(rail(0));
        expect(scrollTo).toHaveBeenLastCalledWith({left: 0, behavior: 'smooth'});
        window.matchMedia = vi.fn().mockReturnValue({matches: true});
        view.rerender(rail(1));
        expect(scrollTo).toHaveBeenLastCalledWith({left: 0, behavior: 'auto'});
        expect(scrollTo).toHaveBeenCalledTimes(2);
        expect(scrollTo.mock.contexts.at(-1)).toBe(screen.getByRole('navigation', {name: 'Workout exercises'}));
    });

    it('lets a user replace zero directly and adjust the value with large named actions', () => {
        render(<ThemeProvider theme={maxGymTheme}><StepperFixture/></ThemeProvider>);
        const input = screen.getByRole('spinbutton', {name: 'Load'});
        fireEvent.change(input, {target: {value: ''}});
        expect(input).toHaveValue(null);
        fireEvent.change(input, {target: {value: '12'}});
        expect(input).toHaveValue(12);
        fireEvent.click(screen.getByRole('button', {name: 'Increase load'}));
        expect(input).toHaveValue(12.5);
        fireEvent.click(screen.getByRole('button', {name: 'Decrease load'}));
        expect(input).toHaveValue(12);
    });

    it('exposes workout state and the pause action without relying on colour', () => {
        render(<ThemeProvider theme={maxGymTheme}><WorkoutProgressHeader sessionName="Arms · 45 min" elapsed="12:42" completedSets={5} totalSets={15} paused={false} busy={false} onBack={() => undefined} onTogglePause={() => undefined}/></ThemeProvider>);
        expect(screen.getByText('5/15 sets completed')).toBeInTheDocument();
        expect(screen.getByRole('button', {name: 'Pause workout'})).toBeInTheDocument();
        expect(screen.getByRole('progressbar', {name: 'Workout progress'})).toHaveAttribute('aria-valuenow', '33');
    });

    it('records the exact repetitions performed even when they are below the target', () => {
        render(<ThemeProvider theme={maxGymTheme}><RepetitionStepperFixture/></ThemeProvider>);
        const input = screen.getByRole('spinbutton', {name: 'Repetitions'});
        fireEvent.click(screen.getByRole('button', {name: 'Decrease repetitions'}));
        expect(input).toHaveValue(7);
        fireEvent.change(input, {target: {value: '5'}});
        expect(input).toHaveValue(5);
        fireEvent.click(screen.getByRole('button', {name: 'Increase repetitions'}));
        expect(input).toHaveValue(6);
    });
});
