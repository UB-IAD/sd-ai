import { jest } from '@jest/globals';
import { simTest } from '../simTest.js';
import { groups, evaluate, CASES } from '../../../evals/categories/abmErrorFixing.js';
import { HELD_OUT_SUFFIX } from '../../../evals/utilities/heldOut.js';
import { CODE_BUGS } from '../../../evals/categories/abmData/bugs.js';
import { FORMATS, renderStarting, applyEdits } from '../../../evals/categories/abmData/starting.js';
import { MECHANICS } from '../../../evals/utilities/individualModels/mechanics.js';
import { candidatePlan } from '../../../evals/utilities/individualModels/scenario.js';
import { fullInterface } from '../individualModelsHelper.js';
import { runStarting } from '../startingModelRunner.js';
import fs from 'fs';

const allTests = Object.values(groups).flat();

describe('abmErrorFixing', () => {
    jest.setTimeout(3600000);

    test('at least half the tests are held out, and planted and clean cases are both on each side', () => {
        const held = Object.entries(groups).filter(([g]) => g.endsWith(HELD_OUT_SUFFIX)).flatMap(([, t]) => t);
        const dev = Object.entries(groups).filter(([g]) => !g.endsWith(HELD_OUT_SUFFIX)).flatMap(([, t]) => t);
        expect(held.length * 2).toBeGreaterThanOrEqual(allTests.length);
        for (const side of [held, dev]) {
            expect(side.some((t) => t.expectations.bug)).toBe(true);
            expect(side.some((t) => !t.expectations.bug)).toBe(true);
        }
        expect(new Set(allTests.map((t) => t.name)).size).toBe(allTests.length);
    });

    test('every bug edit occurs exactly once in its template, and every case has every format', () => {
        for (const [mechanic, bugs] of Object.entries(CODE_BUGS)) {
            for (const [bug, byFormat] of Object.entries(bugs)) {
                for (const format of Object.keys(FORMATS)) {
                    const ext = FORMATS[format].extension;
                    const text = fs.readFileSync(`evals/categories/abmData/starting/${mechanic}.${ext}`, 'utf8');
                    expect(() => applyEdits(text, byFormat[format])).not.toThrow();
                    expect([mechanic, bug, format, renderStarting(mechanic, MECHANICS[mechanic].skins[0], format, bug) !== renderStarting(mechanic, MECHANICS[mechanic].skins[0], format, null)]).toEqual([mechanic, bug, format, true]);
                }
            }
        }
        for (const t of allTests) expect(Object.keys(t.additionalParameters.startingModels).sort()).toEqual(Object.keys(FORMATS).sort());
    });

    test('the starting model carries the skin\'s names and no placeholder', () => {
        for (const t of allTests) {
            for (const [, files] of Object.entries(t.additionalParameters.startingModels)) {
                const text = files[0].content;
                expect(/@\w[\w:]*@/.test(text)).toBe(false);
                for (const n of Object.values(t.expectations.scenario.names.outputs)) expect([t.name, n, text.includes(n)]).toEqual([t.name, n, true]);
            }
        }
    });

    const runs = allTests.flatMap((t) => Object.keys(FORMATS).map((format) => [`${t.name} (${format})`, t, format]));
    simTest.each(runs)('%s: a clean model passes and a planted one fails', async (label, t, format) => {
        const scenario = t.expectations.scenario;
        const plan = candidatePlan(scenario);
        const source = t.additionalParameters.startingModels[format][0].content;
        const answers = await runStarting(format, source, plan.map((p) => ({ seed: p.seed, stopTime: p.stopTime, reportInterval: p.reportInterval, parameters: p.parameters, individuals: p.individuals })));
        const response = { interface: fullInterface(scenario), runs: plan.map((p, i) => ({ ...p, ...answers[i] })) };
        const failures = await evaluate(response, t.expectations);
        if (t.expectations.bug) expect([label, failures.some((f) => f.type === 'Behavior differs')]).toEqual([label, true]);
        else expect([label, failures]).toEqual([label, []]);
        // the same case with its bug fixed passes, so the fix the test asks for is the planted edit undone
        if (t.expectations.bug) {
            const mechanic = scenario.mechanic;
            const skin = MECHANICS[mechanic].skins.find((s) => s.id === scenario.id);
            const fixed = renderStarting(mechanic, skin, format, null);
            const good = await runStarting(format, fixed, plan.map((p) => ({ seed: p.seed, stopTime: p.stopTime, reportInterval: p.reportInterval, parameters: p.parameters, individuals: p.individuals })));
            const ok = await evaluate({ interface: fullInterface(scenario), runs: plan.map((p, i) => ({ ...p, ...good[i] })) }, t.expectations);
            expect([label, 'fixed', ok]).toEqual([label, 'fixed', []]);
        }
    });

    test('CASES covers every planted bug', () => {
        const planted = new Set(CASES.filter((c) => c.bug).map((c) => `${c.mechanic}/${c.bug}`));
        for (const [mechanic, bugs] of Object.entries(CODE_BUGS)) for (const bug of Object.keys(bugs)) expect(planted.has(`${mechanic}/${bug}`)).toBe(true);
    });
});
