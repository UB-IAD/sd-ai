import { jest } from '@jest/globals';
import { simTest } from '../simTest.js';
import { groups, evaluate } from '../../../evals/categories/abmFormulation.js';
import { HELD_OUT_SUFFIX } from '../../../evals/utilities/heldOut.js';
import { referenceResponse } from '../individualModelsHelper.js';

const allTests = Object.values(groups).flat();

describe('abmFormulation', () => {
    jest.setTimeout(3600000);

    test('groups: ordinary and hard, each half held out', () => {
        expect(Object.keys(groups).sort()).toEqual(['formulation', 'formulationHard', 'formulationHardHeldOut', 'formulationHeldOut']);
        const held = Object.entries(groups).filter(([g]) => g.endsWith(HELD_OUT_SUFFIX)).flatMap(([, t]) => t).length;
        expect(held * 2).toBe(allTests.length);
        expect(new Set(allTests.map((t) => t.name)).size).toBe(allTests.length);
    });

    test('a hard test differs from its ordinary twin only in how the trap\'s rule is phrased', () => {
        for (const hard of [...groups.formulationHard, ...groups.formulationHardHeldOut]) {
            const twin = allTests.find((t) => t.name === hard.name.replace(/ hard$/, ''));
            expect(twin).toBeDefined();
            expect(twin.prompt).not.toBe(hard.prompt);
            expect(twin.expectations).toEqual(hard.expectations);
        }
    });

    simTest.each(allTests.map((t) => [t.name, t]))('%s: the correct reference passes and the trap fails', async (name, t) => {
        const good = await evaluate(await referenceResponse(t.expectations.scenario, 'correct'), t.expectations);
        expect([name, good]).toEqual([name, []]);
        const bad = await evaluate(await referenceResponse(t.expectations.scenario, t.expectations.trap), t.expectations);
        // A trap may break other checks too (a holding gone negative no longer counts as "holding nothing").
        expect([name, bad.some((f) => f.type === 'Behavior differs')]).toEqual([name, true]);
    });
});
