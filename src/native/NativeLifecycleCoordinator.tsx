import React, {useContext, useEffect, useRef, useState} from 'react';
import {Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Typography} from '@mui/material';
import {useLocation, useNavigate} from 'react-router-dom';
import {DBContext} from '../context/dbContext';
import {recordDiagnostic} from '../diagnostics/service';
import {REST_TIMER_COMPLETE_EVENT, RestTimerAlarmRepository} from '../pwa/restTimerNotifications';
import {useWorkoutService} from '../workout/useWorkoutService';
import {restAlarmGateway, RestAlarmActionResult} from './restAlarmGateway';
import {hasNativeMigrationDecision, recordNativeMigrationDecision} from './nativeMigrationDecision';
import {NATIVE_BACK_EVENT, resolveNativeBackTarget} from './nativeBackNavigation';

export function NativeLifecycleCoordinator() {
    const service = useWorkoutService();
    const {db} = useContext(DBContext);
    const navigate = useNavigate();
    const location = useLocation();
    const [showMigrationPrompt, setShowMigrationPrompt] = useState(false);
    const routeRef = useRef(location.pathname);

    useEffect(() => {
        routeRef.current = location.pathname;
    }, [location.pathname]);

    useEffect(() => {
        const handleNativeBack = () => {
            const target = resolveNativeBackTarget(routeRef.current);
            // Only reached with no earlier history entry: replace, so that back cannot bounce between two screens.
            if (target) navigate(target, {replace: true});
        };
        window.addEventListener(NATIVE_BACK_EVENT, handleNativeBack);
        return () => window.removeEventListener(NATIVE_BACK_EVENT, handleNativeBack);
    }, [navigate]);

    useEffect(() => {
        if (!service || !db) return;
        let active = true;
        let removeListener: (() => Promise<void>) | undefined;
        let reconcileQueue: Promise<void> = Promise.resolve();

        const reconcile = async (action?: RestAlarmActionResult) => {
            try {
                const alarmRepository = new RestTimerAlarmRepository(db);
                const snoozed = action?.action === 'snooze' && action.timerId && action.previousEndsAtEpochMs && action.endsAtEpochMs && action.generation
                    ? await alarmRepository.snoozeNativeDelivery(
                        action.timerId,
                        action.previousEndsAtEpochMs,
                        action.endsAtEpochMs,
                        action.generation,
                        new Date(action.occurredAtEpochMs ?? Date.now()),
                    )
                    : undefined;
                const delivered = action?.action && action.action !== 'snooze' && action.timerId
                    ? await alarmRepository.acknowledgeNativeDelivery(
                        action.timerId,
                        new Date(action.occurredAtEpochMs ?? Date.now()),
                        action.endsAtEpochMs,
                    )
                    : undefined;
                const snapshot = await service.recover();
                if (!active) return;
                if (delivered) {
                    window.dispatchEvent(new CustomEvent(REST_TIMER_COMPLETE_EVENT, {detail: {sessionId: delivered.sessionId, timerId: delivered.id}}));
                }
                if (snoozed) {
                    window.dispatchEvent(new CustomEvent(REST_TIMER_COMPLETE_EVENT, {detail: {sessionId: snoozed.sessionId, timerId: snoozed.id, snoozed: true}}));
                }
                if (snapshot && (routeRef.current === '/' || action?.action === 'open')) {
                    navigate('/workout/active', {replace: true});
                }
            } catch (error) {
                recordDiagnostic({level: 'error', subsystem: 'BOOT', code: 'BOOT_ACTIVE_SESSION_RECOVERY_FAILED', safeMessage: 'The active workout could not be restored after application launch.', context: {errorClass: error instanceof Error ? error.name : 'UnknownError'}});
            }
        };

        const enqueueReconcile = (action?: RestAlarmActionResult): Promise<void> => {
            reconcileQueue = reconcileQueue.catch(() => undefined).then(() => reconcile(action));
            return reconcileQueue;
        };

        if (restAlarmGateway.isNativeAndroid()) {
            const consumeAction = () => {
                void restAlarmGateway.consumeLastAction()
                    .then((action) => enqueueReconcile(action.action ? action : undefined))
                    .catch((error: unknown) => recordDiagnostic({level: 'warning', subsystem: 'TIMER', code: 'TIMER_STATE_INVALID', safeMessage: 'The native rest alarm action could not be reconciled.', context: {errorClass: error instanceof Error ? error.name : 'UnknownError'}}));
            };
            const consumeWhenVisible = () => { if (document.visibilityState === 'visible') consumeAction(); };
            consumeAction();
            void restAlarmGateway.addActionListener((action) => void enqueueReconcile(action)).then((handle) => { removeListener = handle ? () => handle.remove() : undefined; });
            window.addEventListener('focus', consumeAction);
            document.addEventListener('visibilitychange', consumeWhenVisible);
            return () => {
                active = false;
                window.removeEventListener('focus', consumeAction);
                document.removeEventListener('visibilitychange', consumeWhenVisible);
                void removeListener?.();
            };
        }

        void enqueueReconcile();
        return () => {
            active = false;
            void removeListener?.();
        };
    }, [db, navigate, service]);

    useEffect(() => {
        if (!db || !restAlarmGateway.isNativeAndroid() || hasNativeMigrationDecision(localStorage)) return;
        // This decision deliberately does not inspect IndexedDB: DBGuard may have
        // already seeded plans or exercises before the first native render.
        setShowMigrationPrompt(true);
    }, [db]);

    const continueWithoutImport = () => {
        recordNativeMigrationDecision(localStorage, 'continue-local');
        setShowMigrationPrompt(false);
    };

    const openImport = () => {
        // Selecting the import screen is not a completed migration decision. If
        // the user cancels or import validation fails, offer the choice again.
        setShowMigrationPrompt(false);
        navigate('/backup');
    };

    return <Dialog open={showMigrationPrompt} aria-labelledby="native-migration-title">
        <DialogTitle id="native-migration-title">Bring your existing data?</DialogTitle>
        <DialogContent>
            <Alert severity="info" sx={{mb: 2}}>The Android app has separate local storage. Your web data remains untouched.</Alert>
            <Typography>Export a personal .maxgym backup from the web app, then import it here to keep workouts, programs and photos.</Typography>
        </DialogContent>
        <DialogActions sx={{p: 2, flexDirection: {xs: 'column-reverse', sm: 'row'}, alignItems: 'stretch'}}>
            <Button onClick={continueWithoutImport}>Continue without import</Button>
            <Button variant="contained" onClick={openImport}>Import .maxgym backup</Button>
        </DialogActions>
    </Dialog>;
}
