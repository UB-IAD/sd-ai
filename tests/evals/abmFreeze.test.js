import crypto from 'crypto';
import fs from 'fs';
import { ABM_CATEGORIES } from '../../evals/floors/nullAgents.js';

// The individual-based categories' freeze, taken before any of their held-out material was run
// (2026-12-16): every test then must still be in the same group with the same prompt, starting
// model, parameters and expectations (reference distributions included). Later additions may only
// add tests. A grader fault a held-out run finds is not fixed in place; that material moves to dev.
const SNAPSHOT = JSON.parse(fs.readFileSync('tests/evals/fixtures/abmGroupsAtFreeze.json', 'utf8'));
const hashOf = (t) => crypto.createHash('sha256').update(JSON.stringify([t.prompt, t.currentModel, t.additionalParameters, t.expectations])).digest('hex').slice(0, 16);

describe('frozen individual-based tests', () => {
    test('the snapshot holds every individual-based category', () => {
        expect(new Set(Object.keys(SNAPSHOT).map((k) => k.split('/')[0]))).toEqual(new Set(ABM_CATEGORIES));
    });

    test.each(ABM_CATEGORIES)('%s: every test at the freeze is still there, in the same group, unchanged', async (name) => {
        const { groups } = await import(`../../evals/categories/${name}.js`);
        for (const [key, tests] of Object.entries(SNAPSHOT).filter(([k]) => k.split('/')[0] === name)) {
            const group = key.split('/')[1];
            const now = new Map((groups[group] || []).map((t) => [t.name, hashOf(t)]));
            for (const [testName, hash] of Object.entries(tests)) expect([group, testName, now.get(testName)]).toEqual([group, testName, hash]);
        }
    });
});
