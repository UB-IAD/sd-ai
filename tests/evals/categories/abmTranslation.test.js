import { jest } from '@jest/globals';
import { simTest } from '../simTest.js';
import { groups, scenarios, evaluate, runPlan } from '../../../evals/categories/abmTranslation.js';
import { MECHANICS } from '../../../evals/utilities/individualModels/mechanics.js';
import { loadKeys } from '../../../evals/categories/abmData/scenarios.js';
import { variantsOf } from '../../../evals/categories/abmData/buildKeys.js';
import { referenceResponse } from '../individualModelsHelper.js';

const allTests = Object.values(groups).flat();

describe('abmTranslation', () => {
    jest.setTimeout(3600000);

    test('every mechanic has a dev and a held-out test, and half the tests are held out', () => {
        expect(Object.keys(groups).sort()).toEqual(['translation', 'translationHeldOut']);
        expect(groups.translation.length).toBe(Object.keys(MECHANICS).length);
        expect(groups.translationHeldOut.length).toBe(Object.keys(MECHANICS).length);
        expect(new Set(allTests.map((t) => t.name)).size).toBe(allTests.length);
    });

    test('every test carries the reference distributions for every setting', () => {
        for (const t of allTests) {
            const { scenario, reference } = t.expectations;
            expect([t.name, Object.keys(reference ?? {}).sort()]).toEqual([t.name, Object.keys(scenario.settings).sort()]);
        }
    });

    test('the committed key holds every variant of every mechanic', () => {
        const keys = loadKeys();
        for (const mechanic of Object.keys(MECHANICS)) {
            expect([mechanic, Object.keys(keys[mechanic] ?? {}).sort()]).toEqual([mechanic, variantsOf(mechanic).sort()]);
        }
    });

    test('every prompt names every parameter, output and state it asks for, and its mode is abm', () => {
        for (const t of allTests) {
            const { names } = t.expectations.scenario;
            for (const n of [...Object.values(names.parameters), ...Object.values(names.outputs), ...Object.values(names.states)]) {
                expect([t.name, n, t.prompt.includes(`\`${n}\``)]).toEqual([t.name, n, true]);
            }
            expect(t.additionalParameters.mode).toBe('abm');
        }
    });

    test('the run plan asks for every setting at every seed, plus a repeat', () => {
        const plan = runPlan(allTests[0].expectations);
        const settings = Object.keys(allTests[0].expectations.scenario.settings);
        expect(plan.filter((p) => p.key === 'repeat').length).toBe(1);
        for (const s of settings) expect(plan.filter((p) => p.setting === s && p.key !== 'repeat').length).toBe(20);
    });

    simTest.each(scenarios.map((s) => [s.id, s]))('%s: the reference model passes, and every planted variant of its mechanic fails', async (id, scenario) => {
        const test = allTests.find((t) => t.expectations.scenario.id === id);
        const good = await evaluate(await referenceResponse(test.expectations.scenario, 'correct'), test.expectations);
        expect([id, good]).toEqual([id, []]);
        for (const variant of variantsOf(scenario.mechanic).filter((v) => v !== 'correct')) {
            const failures = await evaluate(await referenceResponse(test.expectations.scenario, variant), test.expectations);
            expect([id, variant, failures.some((f) => f.type === 'Behavior differs')]).toEqual([id, variant, true]);
        }
    });
});
