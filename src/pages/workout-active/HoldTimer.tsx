import React, {useEffect, useRef, useState} from 'react';
import {Box, Button, Paper, Stack, Typography} from '@mui/material';
import {PlayArrow, Stop} from '@mui/icons-material';
import {playHoldEndSignal, prepareRestTimerAudio} from '../../pwa/restTimerNotifications';

/** Seconds to get into position before the hold starts counting. */
export const HOLD_LEAD_IN_SECONDS = 5;

export function HoldTimer({seconds, onFinished}: {seconds: number; onFinished?: () => void}) {
    const [startedAt, setStartedAt] = useState<number>();
    const [now, setNow] = useState(Date.now());
    const [done, setDone] = useState(false);
    const finished = useRef(onFinished);
    finished.current = onFinished;

    useEffect(() => {
        if (startedAt === undefined) return;
        const interval = window.setInterval(() => {
            const current = Date.now();
            setNow(current);
            if (current - startedAt >= (HOLD_LEAD_IN_SECONDS + seconds) * 1000) {
                window.clearInterval(interval);
                setStartedAt(undefined);
                setDone(true);
                void playHoldEndSignal();
                finished.current?.();
            }
        }, 200);
        return () => window.clearInterval(interval);
    }, [startedAt, seconds]);

    const elapsed = startedAt === undefined ? 0 : Math.max(0, (now - startedAt) / 1000);
    const gettingReady = startedAt !== undefined && elapsed < HOLD_LEAD_IN_SECONDS;
    const remaining = startedAt === undefined
        ? (done ? 0 : seconds)
        : Math.ceil(gettingReady ? HOLD_LEAD_IN_SECONDS - elapsed : seconds + HOLD_LEAD_IN_SECONDS - elapsed);

    const toggle = () => {
        if (startedAt !== undefined) { setStartedAt(undefined); return; }
        void prepareRestTimerAudio();
        setDone(false);
        setNow(Date.now());
        setStartedAt(Date.now());
    };

    return <Paper sx={{p: 1.5}}>
        <Stack direction="row" justifyContent="space-between" alignItems="center" gap={1}>
            <Box>
                <Typography variant="caption" color={gettingReady ? 'warning.main' : 'primary.main'}>{gettingReady ? 'GET READY' : done ? 'HOLD COMPLETE' : 'HOLD TIMER'}</Typography>
                <Typography role="timer" sx={{fontSize: 36, fontWeight: 850, fontVariantNumeric: 'tabular-nums', lineHeight: 1.1}}>{remaining} s</Typography>
            </Box>
            <Button variant={startedAt === undefined ? 'contained' : 'outlined'} startIcon={startedAt === undefined ? <PlayArrow/> : <Stop/>} onClick={toggle} sx={{minHeight: 56, minWidth: 140}}>{startedAt === undefined ? (done ? 'Start again' : 'Start hold') : 'Stop'}</Button>
        </Stack>
    </Paper>;
}
