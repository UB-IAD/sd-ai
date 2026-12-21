import fs from 'fs';
import path from 'path';

// sd-ai names no vendor's product in what it adds for individual-based models: the protocol, the
// grading library, the categories, their data and tests, and the generic example experiment. A
// vendor's own experiment files and drivers live with the vendor.
const PRODUCT_NAMES = /\b(stella|isee|planner|anylogic|ventity|netlogo|mesa|agentpy|repast|simio|arena|vensim|powersim|insightmaker)\b/i;

const FILES = [
    'evals/protocol/client.js',
    'evals/protocol/SPEC.md',
    'evals/README.md',
    'evals/experiments/abmExample.json',
    'evals/categories/abmTranslation.js',
    'evals/categories/abmFormulation.js',
    'evals/categories/abmErrorFixing.js',
    'evals/categories/abmFromSFD.js',
    'tests/evals/individualModelsHelper.js',
    'tests/evals/startingModelRunner.js',
    'tests/evals/abmFreeze.test.js',
];
const DIRS = ['evals/utilities/individualModels', 'evals/categories/abmData', 'tests/evals/utilities/individualModels.test.js'];

const walk = (p) => (fs.statSync(p).isDirectory() ? fs.readdirSync(p).flatMap((f) => walk(path.join(p, f))) : [p]);

describe('vendor neutrality', () => {
    test('no individual-based file names a vendor product', () => {
        const files = [...FILES, ...DIRS.flatMap(walk)].filter((f) => !f.endsWith('.json') || f.includes('experiments'));
        expect(files.length).toBeGreaterThan(20);
        for (const f of files) {
            const hit = fs.readFileSync(f, 'utf8').match(PRODUCT_NAMES);
            expect([f, hit?.[0] ?? null]).toEqual([f, null]);
        }
    });

    test('no prompt of an individual-based test names a vendor product', async () => {
        for (const name of ['abmTranslation', 'abmFormulation', 'abmErrorFixing', 'abmFromSFD']) {
            const { groups } = await import(`../../evals/categories/${name}.js`);
            for (const t of Object.values(groups).flat()) {
                expect([t.name, t.prompt.match(PRODUCT_NAMES)?.[0] ?? null]).toEqual([t.name, null]);
            }
        }
    });
});
