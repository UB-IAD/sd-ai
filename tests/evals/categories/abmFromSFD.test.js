import { jest } from '@jest/globals';
import { simTest } from '../simTest.js';
import { groups, evaluate, equationsText } from '../../../evals/categories/abmFromSFD.js';
import { SFDS } from '../../../evals/categories/abmData/sfds.js';
import { HELD_OUT_SUFFIX } from '../../../evals/utilities/heldOut.js';
import { loadSfdKeys } from '../../../evals/categories/abmData/scenarios.js';
import { sfdValuesFor } from '../../../evals/categories/abmData/buildKeys.js';
import { referenceResponse } from '../individualModelsHelper.js';

const allTests = Object.values(groups).flat();

describe('abmFromSFD', () => {
    jest.setTimeout(3600000);

    test('groups: ordinary and hard, half held out, every test with its starting model and key', () => {
        expect(Object.keys(groups).sort()).toEqual(['fromSFD', 'fromSFDHard', 'fromSFDHardHeldOut', 'fromSFDHeldOut']);
        const held = Object.entries(groups).filter(([g]) => g.endsWith(HELD_OUT_SUFFIX)).flatMap(([, t]) => t);
        expect(held.length * 2).toBe(allTests.length);
        for (const t of allTests) {
            expect(Array.isArray(t.currentModel.variables)).toBe(true);
            expect(Object.keys(t.expectations.reference).sort()).toEqual([...SFDS[t.expectations.scenario.sfd].compare].sort());
            for (const v of t.currentModel.variables) expect([t.name, v.name, t.prompt.includes(v.name)]).toEqual([t.name, v.name, true]);
        }
    });

    test('the equations name every stock, flow and constant', () => {
        const text = equationsText(allTests[0].currentModel);
        for (const v of allTests[0].currentModel.variables) expect(text).toContain(v.name);
    });

    simTest.each(Object.keys(SFDS))('%s: the committed key is the SFD\'s own trajectory', async (key) => {
        expect(await sfdValuesFor(key)).toEqual(loadSfdKeys()[key]);
    });

    simTest.each(allTests.map((t) => [t.name, t]))('%s: the individual-level reference passes with exact and Euler probabilities; its trap and a deterministic copy fail', async (name, t) => {
        const { scenario } = t.expectations;
        for (const variant of ['correct', 'euler_probability']) {
            const good = await evaluate(await referenceResponse(scenario, variant), t.expectations);
            expect([name, variant, good]).toEqual([name, variant, []]);
        }
        const trap = SFDS[scenario.sfd].trap;
        if (trap) {
            const bad = await evaluate(await referenceResponse(scenario, trap), t.expectations);
            expect([name, trap, bad.some((f) => f.type === 'Behavior differs')]).toEqual([name, trap, true]);
        }
        // every seed answered with seed 1's run: what an aggregate model relabeled as individuals gives
        const response = await referenceResponse(scenario, 'correct');
        const firstOf = (setting) => response.runs.find((r) => r.key === `${setting}#1`);
        response.runs = response.runs.map((r) => ({ ...r, outputs: firstOf(r.setting).outputs, individuals: firstOf(r.setting).individuals }));
        const flat = await evaluate(response, t.expectations);
        expect([name, flat.map((f) => f.type).includes('No variation')]).toEqual([name, true]);
    });
});
