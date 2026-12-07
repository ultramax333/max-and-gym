import type {DexieDB} from '../db/db';
import {ExerciseCatalogRepository} from '../exerciseCatalog/ExerciseCatalogRepository';
import {ProgramRepository} from './ProgramRepository';
import {PROGRAM_TEMPLATES} from './templates';

/** Brings ready-made sessions saved by an earlier app version up to date. */
export async function upgradeSavedTemplates(db: DexieDB): Promise<void> {
    const programs = new ProgramRepository(db);
    const catalog = new ExerciseCatalogRepository(db);
    for (const template of PROGRAM_TEMPLATES) {
        if (!await db.trainingProgram.get(template.id)) continue;
        await catalog.ensureSeed();
        await programs.upgradeTemplate(template, (id) => catalog.get(id));
    }
}
