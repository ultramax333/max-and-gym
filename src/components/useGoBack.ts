import {useCallback} from 'react';
import {useLocation, useNavigate} from 'react-router-dom';

/**
 * One step back in the history, never more. When the screen was opened directly (nothing earlier in this app
 * to return to, for example after a reload or a link), it goes to the fallback screen instead of leaving the app.
 */
export function useGoBack(fallback: string) {
    const navigate = useNavigate();
    const location = useLocation();
    const firstEntry = location.key === 'default';
    return useCallback(() => {
        if (firstEntry) navigate(fallback, {replace: true});
        else navigate(-1);
    }, [firstEntry, navigate, fallback]);
}
