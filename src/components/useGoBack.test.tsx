import React from 'react';
import {describe, expect, it} from 'vitest';
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, Route, Routes, useLocation} from 'react-router-dom';
import {useGoBack} from './useGoBack';

function Screen({name}: {name: string}) {
    const goBack = useGoBack('/home');
    const location = useLocation();
    return <div><p>{name} at {location.pathname}</p><button type="button" onClick={goBack}>Back now</button></div>;
}

function renderAt(entries: string[]) {
    return render(<MemoryRouter initialEntries={entries} initialIndex={entries.length - 1}><Routes>
        <Route path="/home" element={<Screen name="Home"/>}/><Route path="/list" element={<Screen name="List"/>}/><Route path="/detail" element={<Screen name="Detail"/>}/>
    </Routes></MemoryRouter>);
}

describe('useGoBack', () => {
    it('goes back exactly one screen', async () => {
        renderAt(['/home', '/list', '/detail']);
        await userEvent.click(screen.getByRole('button', {name: 'Back now'}));
        expect(await screen.findByText('List at /list')).toBeInTheDocument();
    });
    it('goes to the fallback screen when nothing earlier exists, instead of leaving', async () => {
        renderAt(['/detail']);
        await userEvent.click(screen.getByRole('button', {name: 'Back now'}));
        expect(await screen.findByText('Home at /home')).toBeInTheDocument();
    });
});
