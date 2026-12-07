import {expect, Page, test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {GENERATOR_VERSION} from '../src/generator/types';

const packageVersion = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {version: string}).version;

async function bootstrapAnonymousProfile(page: Page): Promise<void> {
    await page.goto('./');
    await expect(page).toHaveURL(/#\/onboarding/);
    await page.evaluate(() => {
        localStorage.setItem('userName', 'Default User');
        localStorage.setItem('onboardingCompleted', 'true');
        localStorage.setItem('lang', 'en');
        localStorage.setItem('featureLevel', 'advanced');
        localStorage.setItem('useLbs', 'false');
    });
}

async function assertNoHorizontalOverflow(page: Page): Promise<void> {
    const dimensions = await page.evaluate(() => ({viewport: document.documentElement.clientWidth, content: document.documentElement.scrollWidth}));
    expect(dimensions.content).toBeLessThanOrEqual(dimensions.viewport);
}

test('equipment save errors are recoverable and workout photo editing preserves the draft', async ({page}, testInfo) => {
    await bootstrapAnonymousProfile(page);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.name));
    await page.goto('./#/library/fedb%3ABarbell_Curl');
    await page.getByRole('button', {name: 'Correct equipment'}).click();
    await page.evaluate(() => {
        const put = IDBObjectStore.prototype.put;
        let rejectOnce = true;
        IDBObjectStore.prototype.put = function (...args: Parameters<typeof put>) {
            if (this.name === 'exercisePreference' && rejectOnce) {
                rejectOnce = false;
                throw new DOMException('Synthetic test', 'QuotaExceededError');
            }
            return put.apply(this, args);
        };
    });
    await page.getByRole('button', {name: 'Save', exact: true}).click();
    await expect(page.getByRole('dialog').getByText(/Could not save equipment/)).toBeVisible();
    expect(errors).toEqual([]);
    await page.getByRole('button', {name: 'Save', exact: true}).click();
    await expect(page.getByText('Equipment and access saved.')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.goto('./#/workout/active');
    await page.getByRole('button', {name: 'Start', exact: true}).click();
    const load = page.getByRole('spinbutton', {name: 'Load', exact: true});
    await load.fill('123');
    await page.getByRole('button', {name: 'Correct equipment'}).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await assertNoHorizontalOverflow(page);
    await page.screenshot({path: testInfo.outputPath('equipment-editor-active.png'), animations: 'disabled'});
    await page.getByRole('button', {name: 'Save', exact: true}).click();
    await expect(page.getByText(/Saved for future sessions and alternatives/)).toBeVisible();
    await page.getByRole('button', {name: 'OK', exact: true}).click();
    await expect(load).toHaveValue('123');
    await page.getByRole('button', {name: /^Enlarge /}).first().click();
    await expect(page.getByRole('dialog').getByRole('img')).toBeVisible();
    await page.screenshot({path: testInfo.outputPath('enlarged-workout-photo.png'), animations: 'disabled'});
    await page.getByRole('button', {name: 'Close photo'}).click();
    await expect(load).toHaveValue('123');
    expect(errors).toEqual([]);
});

test('release identity and subpath routes are available', async ({page}) => {
    await bootstrapAnonymousProfile(page);
    await page.goto('./#/diagnostics');
    await expect(page.getByText(packageVersion, {exact: true})).toBeVisible();
    await expect(page.getByText('8 / 2', {exact: true})).toBeVisible();
    await expect(page.getByText(`${GENERATOR_VERSION} / 9`, {exact: true})).toBeVisible();
    await assertNoHorizontalOverflow(page);
});

test('focused active alternatives reject stale upper-body choices and retain equipment after reload', async ({page}, testInfo) => {
    await bootstrapAnonymousProfile(page);
    await page.goto('./#/workout/active');
    await page.getByRole('button', {name:'Start', exact:true}).click();
    await expect(page.getByRole('button', {name:'Complete set', exact:true})).toBeVisible();
    // Only this isolated Playwright profile is changed; no user data is used.
    await page.evaluate(async () => {
        const request = <T,>(r: IDBRequest<T>) => new Promise<T>((resolve,reject) => {r.onsuccess=()=>resolve(r.result); r.onerror=()=>reject(r.error);});
        const database = await request(indexedDB.open('weightlog'));
        const read = database.transaction(['workoutSession','sessionExercise'],'readonly');
        const sessions = await request(read.objectStore('workoutSession').getAll());
        const session = sessions.find(s => s.status === 'active');
        const exercises = await request(read.objectStore('sessionExercise').getAll());
        const exercise = exercises.find(e => e.id === session.currentSessionExerciseId);
        const write = database.transaction(['workoutSession','sessionExercise'],'readwrite');
        write.objectStore('workoutSession').put({...session,trainingContext:{zone:'glutes',goal:'hypertrophy'},selectionConstraints:{equipment:['machine'],blockedExerciseIds:['fedb:Leg_Press'],blockedTags:[]}});
        write.objectStore('sessionExercise').put({...exercise,exerciseId:'fedb:Barbell_Hip_Thrust',exerciseNameSnapshot:'Barbell Hip Thrust',alternativeExerciseIdsSnapshot:['fedb:Tricep_Dumbbell_Kickback','fedb:Barbell_Full_Squat','fedb:Leg_Press','fedb:Thigh_Abductor']});
        await new Promise<void>((resolve,reject) => {write.oncomplete=()=>resolve();write.onerror=()=>reject(write.error);});
        database.close();
    });
    await page.reload();
    await expect(page.getByRole('button', {name:'Choose alternative',exact:true})).toBeEnabled();
    await page.getByRole('button', {name:'Choose alternative',exact:true}).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('Thigh Abductor', {exact:true})).toBeVisible();
    await expect(dialog.getByRole('button',{name:'Use this exercise'})).toHaveCount(1);
    await expect(dialog.getByText('Tricep Dumbbell Kickback',{exact:true})).toHaveCount(0);
    await expect(dialog.getByText('Leg Press',{exact:true})).toHaveCount(0);
    await assertNoHorizontalOverflow(page);
    await page.screenshot({path:testInfo.outputPath('glutes-alternatives.png')});
    await dialog.getByRole('button',{name:'Use this exercise'}).click();
    await expect(page.getByRole('status').filter({hasText:'was replaced with Thigh Abductor'})).toBeVisible();
    await expect(page.getByText('0/6 sets completed')).toBeVisible();
    await page.getByRole('button', {name: 'Remove one set'}).click();
    await page.getByRole('button', {name: 'Adjust plan'}).click();
    await expect(page.getByRole('status').filter({hasText:'unstarted set removed'})).toBeVisible();
    await expect(page.getByText('0/5 sets completed')).toBeVisible();
    await expect(page.getByLabel('Session time estimate')).toContainText('Projected total');
    await page.reload();
    await expect(page.getByText('0/5 sets completed')).toBeVisible();
    await assertNoHorizontalOverflow(page);
});

test('library primary muscle filter excludes incidental glute involvement by default', async ({page}, testInfo) => {
    await bootstrapAnonymousProfile(page);
    await page.goto('./#/library');
    await page.getByRole('button',{name:'Filters',exact:true}).click();
    await page.getByLabel('Muscle',{exact:true}).click();
    await page.getByRole('option',{name:'glutes',exact:true}).click();
    await expect(page.getByRole('checkbox',{name:'Include secondary muscles'})).not.toBeChecked();
    await page.getByRole('button',{name:'Apply',exact:true}).click();
    await expect(page.getByText('Barbell Hip Thrust',{exact:true})).toBeVisible();
    await expect(page.getByText("Landmine 180's",{exact:true})).toHaveCount(0);
    await assertNoHorizontalOverflow(page);
    await page.screenshot({path:testInfo.outputPath('library-muscle-filter.png')});
    await page.getByRole('button',{name:'Filters',exact:true}).click();
    await page.getByRole('checkbox',{name:'Include secondary muscles'}).check();
    await page.getByRole('button',{name:'Apply',exact:true}).click();
    await expect(page.getByText("Landmine 180's",{exact:true})).toBeVisible();
    await assertNoHorizontalOverflow(page);
});

test('@a11y phone routes have headings, named controls and no overflow', async ({page}) => {
    await bootstrapAnonymousProfile(page);
    for (const route of ['/', '/train', '/train/core-videos', '/programs', '/programs/generate', '/progress', '/library', '/settings', '/apps', '/history', '/diagnostics']) {
        await page.goto(`./#${route}`);
        await expect(page.locator('main, [role="main"]').first()).toBeVisible();
        await expect(page.locator('h1').first()).toBeVisible();
        await assertNoHorizontalOverflow(page);
        const unnamed = await page.locator('button:not([aria-label])').evaluateAll((buttons) => buttons.filter((button) => !(button.textContent ?? '').trim() && !button.getAttribute('title')).length);
        expect(unnamed).toBe(0);
    }
});

test('@a11y primary workout controls meet the 48px target', async ({page}) => {
    await bootstrapAnonymousProfile(page);
    await page.goto('./#/workout/active');
    const start = page.getByRole('button', {name: /start/i});
    await expect(start).toBeVisible();
    const box = await start.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(48);
    await start.click();
    await expect(page.getByRole('button', {name: /complete set/i})).toBeVisible();
    await assertNoHorizontalOverflow(page);
});

test('Pixel 9a quick generator previews a coherent local session with photos', async ({page}) => {
    await bootstrapAnonymousProfile(page);
    await page.goto('./#/programs/generate');
    await expect(page.getByRole('heading', {name: 'Workout generator'})).toBeVisible();
    await expect(page.getByLabel('Body area')).toBeVisible();
    await expect(page.getByLabel('Duration')).toBeVisible();
    await expect(page.getByLabel('Recovery between sets')).toBeVisible();
    await page.getByRole('button', {name: 'Generate session'}).click();
    await expect(page.getByText('SESSION READY', {exact: true})).toBeVisible();
    await expect(page.getByRole('button', {name: 'Start this session'})).toBeVisible();
    await expect(page.getByRole('img')).not.toHaveCount(0);
    await expect(page.getByRole('button', {name: 'Replace exercise'}).first()).toBeVisible();
    await expect(page.getByText('Load calibration needed').first()).toBeVisible();
    await expect(page.getByText('RIR 2').first()).toBeVisible();
    await expect(page.getByRole('heading', {name: 'Session time plan'})).toBeVisible();
    await expect(page.getByRole('button', {name: /Move .* later/}).first()).toBeEnabled();
    await assertNoHorizontalOverflow(page);

    await page.getByRole('button', {name: 'Start this session'}).click();
    await page.getByRole('button', {name: 'Start workout', exact: true}).click();
    await expect(page.getByText('GOAL LOAD GUIDE', {exact: true})).toBeVisible();
    await expect(page.getByText('Rate for this training type')).toBeVisible();
    await page.getByRole('button', {name: '5 out of 5'}).click();
    await expect(page.getByRole('status')).toContainText('rated 5/5');
    const plan = page.locator('section[aria-labelledby="workout-plan-title"]');
    const previews = plan.getByRole('button').filter({has: page.locator('svg[data-testid="VisibilityIcon"]')});
    await expect(previews.nth(1)).toBeVisible();
    await previews.nth(1).click();
    await expect(page.getByText('UPCOMING EXERCISE', {exact: true})).toBeVisible();
    await expect(page.getByRole('dialog').getByRole('img').first()).toBeVisible();
});

test('back focus separates full, upper and lower back on mobile @visual', async ({page}) => {
    await bootstrapAnonymousProfile(page);
    await page.goto('./#/programs/generate');
    await page.getByLabel('Body area').click();
    await expect(page.getByRole('option', {name: 'Full back'})).toBeVisible();
    await expect(page.getByRole('option', {name: 'Upper back'})).toBeVisible();
    await page.getByRole('option', {name: 'Lower back', exact: true}).click();
    await expect(page.getByText('A short focus using exercises whose primary target is lower back.')).toBeVisible();
    await page.getByLabel('Duration').click();
    await expect(page.getByRole('option', {name: '45 minutes'})).toBeDisabled();
    await page.keyboard.press('Escape');
    await page.getByRole('button', {name: 'Generate session'}).click();
    await expect(page.getByText('SESSION READY', {exact: true})).toBeVisible();
    await expect(page.getByRole('img')).not.toHaveCount(0);
    await assertNoHorizontalOverflow(page);

    await page.getByLabel('Body area').click();
    await page.getByRole('option', {name: 'Lower back + supporting work'}).click();
    await expect(page.getByText('Direct lower-back exercises plus a few reviewed lifts')).toBeVisible();
    await page.getByLabel('Duration').click();
    await expect(page.getByRole('option', {name: '60 minutes'})).toBeDisabled();
    await page.getByRole('option', {name: '45 minutes'}).click();
    await page.getByRole('button', {name: 'Generate session'}).click();
    await expect(page.getByText('SESSION READY', {exact: true})).toBeVisible();
    await expect(page.getByText('Direct lower back', {exact: true}).first()).toBeVisible();
    await expect(page.getByText('Lower back secondary', {exact: true}).first()).toBeVisible();
    await assertNoHorizontalOverflow(page);

    await page.getByLabel('Body area').click();
    await page.getByRole('option', {name: 'Full back'}).click();
    await page.getByRole('button', {name: 'Generate session'}).click();
    await expect(page.getByRole('heading', {name: 'Hyperextensions (Back Extensions)'})).toBeVisible();
    await expect(page.getByText('Back-extension bench', {exact: true})).toBeVisible();
    await assertNoHorizontalOverflow(page);
});

test('the knee body area builds a short session from its plan @visual', async ({page}) => {
    await bootstrapAnonymousProfile(page);
    await page.goto('./#/programs/generate');
    await page.getByLabel('Body area').click();
    await page.getByRole('option', {name: 'Knee', exact: true}).click();
    await expect(page.getByLabel('Training goal')).toHaveCount(0);
    await expect(page.getByLabel('Recovery between sets')).toHaveText('As planned');
    await page.getByLabel('Duration').click();
    await page.getByRole('option', {name: '15 minutes'}).click();
    await page.getByRole('button', {name: 'Generate session'}).click();
    await expect(page.getByRole('heading', {name: 'Knee-friendly legs · Phase 1'})).toBeVisible();
    await expect(page.getByRole('heading', {name: 'Wall Sit · Knee'})).toBeVisible();
    await expect(page.getByText('Left out to fit the time:')).toBeVisible();
    await expect(page.getByRole('button', {name: 'More hold for Wall Sit · Knee'})).toBeVisible();
    await assertNoHorizontalOverflow(page);
    await page.getByRole('button', {name: 'Start this session'}).click();
    await expect(page.getByRole('heading', {name: 'Equipment order'})).toBeVisible();
});

test('equipment order puts bench exercises first and survives reopening @visual', async ({page}) => {
    await bootstrapAnonymousProfile(page);
    await page.goto('./#/train');
    await page.getByRole('heading', {name: 'Arms · 45 min'}).click();
    await expect(page.getByRole('heading', {name: 'Equipment order'})).toBeVisible();
    const earlier = page.getByRole('button', {name: 'Move Bench earlier'});
    await earlier.click();
    await expect(page.getByRole('list', {name: 'Ordered exercises'}).getByRole('listitem').first()).toContainText('Decline Dumbbell Triceps Extension');
    await assertNoHorizontalOverflow(page);
    expect((await earlier.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(48);
    await page.screenshot({path: `artifacts/playwright/equipment-setup-${page.viewportSize()?.width}.png`});
    await page.getByRole('button', {name: 'Start workout', exact: true}).click();
    await expect(page.getByRole('heading', {name: 'Decline Dumbbell Triceps Extension', exact: true})).toBeVisible();
    await expect(page.getByText('0/15 sets completed')).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', {name: 'Decline Dumbbell Triceps Extension', exact: true})).toBeVisible();
    await expect(page.getByRole('navigation', {name: 'Workout exercises'}).getByText(/1\. Decline.*Bench/)).toBeVisible();
    await assertNoHorizontalOverflow(page);
});

test('an occupied machine can be deferred or replaced without losing the session', async ({page}) => {
    await bootstrapAnonymousProfile(page);
    await page.goto('./#/workout/active');
    await page.getByRole('button', {name: 'Start'}).click();
    await expect(page.getByRole('heading', {name: 'Machine occupied?'})).toBeVisible();
    await page.getByRole('button', {name: 'Do later'}).click();
    await expect(page.getByRole('status').filter({hasText: 'moved to later'})).toBeVisible();
    const chooseAlternative = page.getByRole('button', {name: 'Choose alternative'});
    await expect(chooseAlternative).toBeEnabled();
    await chooseAlternative.click();
    await expect(page.getByRole('heading', {name: 'Choose an alternative', exact: true})).toBeVisible();
    await page.getByRole('button', {name: 'Use this exercise'}).first().click();
    await expect(page.getByRole('status').filter({hasText: 'was replaced with'})).toBeVisible();
    await expect(page.getByText('0/6 sets completed')).toBeVisible();
    await page.getByRole('button', {name: 'Add one set'}).click();
    await page.getByRole('button', {name: 'Adjust plan'}).click();
    await expect(page.getByRole('status')).toContainText('one untouched future set removed');
    await expect(page.getByText('0/6 sets completed')).toBeVisible();
});

test('completed workout summary compares time and recaps every exercise', async ({page}) => {
    await bootstrapAnonymousProfile(page);
    await page.goto('./#/workout/active');
    await page.getByRole('button', {name: 'Start'}).click();
    await page.getByRole('button', {name: 'Complete set'}).click();
    await page.getByRole('button', {name: 'Finish workout'}).click();
    await page.getByRole('button', {name: 'Finish', exact: true}).click();
    await expect(page.getByRole('heading', {name: 'Exercise recap'})).toBeVisible();
    await expect(page.getByText('1/6')).toBeVisible();
    await expect(page.getByText(/Last 16 kg × 8/)).toBeVisible();
    await expect(page.getByText(/no automatic load increase is applied/i)).toBeVisible();
});

test('Pixel 9a training screen keeps every action reachable and the 45-minute arm workout shows local photos', async ({page}) => {
    await bootstrapAnonymousProfile(page);
    await page.goto('./#/workout/active');
    await page.getByRole('button', {name: 'Start'}).click();
    await page.goto('./#/train');
    await expect(page.getByText(/^v\d+\.\d+\.\d+ · build (?:\d+|local)$/)).toBeVisible();
    const main = page.locator('main');
    const lastCard = page.getByRole('heading', {name: 'Core video classes'});
    const dimensions = await main.evaluate((element) => ({clientHeight: element.clientHeight, scrollHeight: element.scrollHeight}));
    if (dimensions.scrollHeight > dimensions.clientHeight) {
        await main.hover();
        await page.mouse.wheel(0, 1200);
        await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    }
    await lastCard.scrollIntoViewIfNeeded();
    await expect(lastCard).toBeVisible();

    await page.getByRole('heading', {name: 'Arms · 45 min'}).click();
    await expect(page.getByRole('dialog', {name: 'Start Arms · 45 min?'})).toBeVisible();
    await page.getByRole('button', {name: 'Start arm workout'}).click();
    await page.getByRole('button', {name: 'Start workout', exact: true}).click();
    await expect(page.getByText('0/15 sets completed')).toBeVisible();
    const workoutPlan = page.getByRole('heading', {name: 'Workout plan · 5 exercises'}).locator('..');
    for (const exerciseName of ['Dumbbell Bicep Curl', 'Dumbbell One-Arm Triceps Extension', 'Hammer Curls', 'Decline Dumbbell Triceps Extension', 'Concentration Curls']) {
        await expect(workoutPlan.getByText(exerciseName, {exact: true})).toBeVisible();
    }
    await expect(page.getByRole('heading', {name: 'Dumbbell Bicep Curl'})).toBeVisible();
    await expect(page.getByRole('heading', {name: 'How to move'})).toBeVisible();
    await expect(page.getByRole('img', {name: 'Dumbbell Bicep Curl starting position'})).toBeVisible();
    await expect(page.getByRole('img', {name: 'Dumbbell Bicep Curl finishing position'})).toBeVisible();
    await expect(page.getByRole('button', {name: /use .* kg as default/i})).toBeVisible();
    await page.getByRole('button', {name: 'Switch here'}).first().click();
    await expect(page.getByRole('status')).toContainText('Exercise changed');
    await expect(page.getByRole('heading', {name: 'Dumbbell One-Arm Triceps Extension'})).toBeVisible();
    const activeMain = page.locator('main');
    const activeDimensions = await activeMain.evaluate((element) => ({clientHeight: element.clientHeight, scrollHeight: element.scrollHeight}));
    expect(activeDimensions.scrollHeight).toBeGreaterThan(activeDimensions.clientHeight);
    await activeMain.hover();
    await page.mouse.wheel(0, 1600);
    await expect.poll(() => activeMain.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    await expect(page.getByRole('button', {name: 'Finish workout'})).toBeVisible();
});

test('core video library remains local until a professional class is opened', async ({page}) => {
    await bootstrapAnonymousProfile(page);
    await page.goto('./#/train/core-videos');
    await expect(page.getByRole('heading', {name: 'Professional video classes'})).toBeVisible();
    await expect(page.getByText('5 classes · 0 added by you')).toBeVisible();
    const first = page.getByRole('link', {name: 'Open on YouTube'}).first();
    await expect(first).toHaveAttribute('href', /^https:\/\/www\.youtube\.com\/watch\?v=[A-Za-z0-9_-]{11}$/);
    await expect(first).toHaveAttribute('target', '_blank');
    await expect(first).toHaveAttribute('rel', /noopener/);
    await assertNoHorizontalOverflow(page);
});

test('a stale completed-set pointer recovers to the next set after reload', async ({page}) => {
    await bootstrapAnonymousProfile(page);
    await page.goto('./#/workout/active');
    await page.getByRole('button', {name: 'Start'}).click();
    await page.getByRole('button', {name: 'Complete set'}).click();
    await expect(page.getByText('1/6 sets completed')).toBeVisible();
    await expect(page.getByRole('heading', {name: 'Set 2'})).toBeVisible();

    await page.evaluate(async () => {
        const request = <T,>(value: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
            value.onsuccess = () => resolve(value.result);
            value.onerror = () => reject(value.error);
        });
        const database = await request(indexedDB.open('weightlog'));
        const read = database.transaction(['workoutSession', 'performedSet'], 'readonly');
        const sessions = await request(read.objectStore('workoutSession').getAll()) as Array<{id: string; status: string; currentSetId: string}>;
        const sets = await request(read.objectStore('performedSet').getAll()) as Array<{id: string; sessionId: string; status: string}>;
        const session = sessions.find((entry) => entry.status === 'active');
        const completed = sets.find((entry) => entry.sessionId === session?.id && entry.status === 'completed');
        if (!session || !completed) throw new Error('The stale-pointer fixture could not be created.');
        const write = database.transaction('workoutSession', 'readwrite');
        write.objectStore('workoutSession').put({...session, currentSetId: completed.id});
        await new Promise<void>((resolve, reject) => {
            write.oncomplete = () => resolve();
            write.onerror = () => reject(write.error);
            write.onabort = () => reject(write.error);
        });
        database.close();
    });

    await page.reload();
    await expect(page.getByText('1/6 sets completed')).toBeVisible();
    await expect(page.getByRole('heading', {name: 'Set 2'})).toBeVisible();
    await expect(page.getByRole('button', {name: 'Complete set'})).toBeVisible();
});

test('active workout route and expired rest timer recover after a process-style root launch', async ({page}) => {
    await bootstrapAnonymousProfile(page);
    await page.goto('./#/workout/active');
    await page.getByRole('button', {name: 'Start'}).click();
    await page.getByRole('button', {name: 'Complete set'}).click();
    await expect(page.getByText('1/6 sets completed')).toBeVisible();

    await page.evaluate(async () => {
        const request = <T,>(value: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
            value.onsuccess = () => resolve(value.result);
            value.onerror = () => reject(value.error);
        });
        const database = await request(indexedDB.open('weightlog'));
        const read = database.transaction('restTimer', 'readonly');
        const timers = await request(read.objectStore('restTimer').getAll()) as Array<{id: string; status: string}>;
        const timer = timers.find((entry) => entry.status === 'running');
        if (!timer) throw new Error('The running rest timer fixture is missing.');
        const write = database.transaction('restTimer', 'readwrite');
        write.objectStore('restTimer').put({...timer, endsAt: new Date(Date.now() + 300).toISOString()});
        await new Promise<void>((resolve, reject) => {
            write.oncomplete = () => resolve();
            write.onerror = () => reject(write.error);
            write.onabort = () => reject(write.error);
        });
        database.close();
    });

    await page.goto('./#/');
    await page.reload();
    await expect(page).toHaveURL(/#\/workout\/active/);
    await expect(page.getByRole('heading', {name: 'Set 2'})).toBeVisible();
    await expect.poll(() => page.evaluate(async () => {
        const request = <T,>(value: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
            value.onsuccess = () => resolve(value.result);
            value.onerror = () => reject(value.error);
        });
        const database = await request(indexedDB.open('weightlog'));
        const read = database.transaction('restTimer', 'readonly');
        const timers = await request(read.objectStore('restTimer').getAll()) as Array<{status: string}>;
        database.close();
        return timers.at(-1)?.status;
    })).toBe('completed');

    await expect(page.getByText('REST', {exact: true})).toHaveCount(0);
    await assertNoHorizontalOverflow(page);
});

test('@offline shell, workout and diagnostics reopen without network', async ({page, context}) => {
    await bootstrapAnonymousProfile(page);
    await page.goto('./#/workout/active');
    await page.getByRole('button', {name: /start/i}).click();
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await page.waitForFunction(() => Boolean(navigator.serviceWorker?.controller));
    await context.setOffline(true);
    await page.reload();
    await expect(page.getByRole('button', {name: /complete set/i})).toBeVisible();
    await page.goto('./#/diagnostics');
    await expect(page.getByRole('button', {name: /self-test/i})).toBeVisible();
    await assertNoHorizontalOverflow(page);
});

test('@visual representative release screens render at the target viewport', async ({page}, testInfo) => {
    await bootstrapAnonymousProfile(page);
    for (const route of ['/', '/train', '/programs', '/programs/generate', '/workout/active', '/progress', '/library', '/settings', '/apps', '/backup', '/diagnostics']) {
        await page.goto(`./#${route}`);
        await expect(page.locator('body')).toBeVisible();
        await page.screenshot({path: testInfo.outputPath(`${route.replaceAll('/', '-') || 'home'}.png`), fullPage: true});
        await assertNoHorizontalOverflow(page);
    }
});

test('representative use contacts only the production origin', async ({page}) => {
    const expectedOrigin = new URL(test.info().project.use.baseURL as string).origin;
    const origins = new Set<string>();
    page.on('request', (request) => {
        const url = new URL(request.url());
        if (url.protocol === 'http:' || url.protocol === 'https:') origins.add(url.origin);
    });
    await bootstrapAnonymousProfile(page);
    for (const route of ['/library', '/train/core-videos', '/progress/photos', '/backup', '/diagnostics']) await page.goto(`./#${route}`);
    expect([...origins]).toEqual([expectedOrigin]);
});
