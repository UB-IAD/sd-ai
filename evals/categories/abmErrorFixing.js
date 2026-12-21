/**
 * abmErrorFixing: find and fix the error in an agent-based model, against its specification.
 *
 * Each test starts the session with a working model of a mechanic (evals/utilities/
 * individualModels/mechanics.js) and its full specification. Most models carry one planted bug
 * (abmData/bugs.js): a rate used as a probability, diagonal cells left out of the neighborhood,
 * individuals removed from a list while it is being walked, exposure that is overwritten instead of
 * accumulated, a holding allowed to go negative. Some carry none, and must be left behaving as
 * they do.
 *
 * Starting models come in several formats (abmData/starting.js: python, r). An app gets the one
 * its config's `startingFormats` names; a test with no format the app opens does not apply to it.
 * Grading is by behavior only, through the runs the app does (see abmTranslation), so it reads no
 * code and works the same in every format.
 *
 * @module categories/abmErrorFixing
 */

import { validateEvaluationResult } from '../evaluationSchema.js';
import { splitHeldOut } from '../utilities/heldOut.js';
import { withFloors } from '../floors/statement.js';
import { MECHANICS } from '../utilities/individualModels/mechanics.js';
import { candidatePlan, interfaceText } from '../utilities/individualModels/scenario.js';
import { gradeRuns, CRITERIA } from '../utilities/individualModels/grade.js';
import { buildScenario, expectationsFor, CHECKING_NOTE } from './abmData/scenarios.js';
import { startingModels, FORMATS } from './abmData/starting.js';

/** Every case: a mechanic, the skin it wears, its split, and its planted bug (null for a clean model). */
export const CASES = [
    { mechanic: 'contagion', skin: 0, split: 'dev', bug: 'linear_recovery' },
    { mechanic: 'contagion', skin: 1, split: 'heldout', bug: null },
    { mechanic: 'relocation', skin: 1, split: 'heldout', bug: 'four_neighbors' },
    { mechanic: 'relocation', skin: 0, split: 'dev', bug: null },
    { mechanic: 'colony', skin: 0, split: 'dev', bug: 'skip_after_death' },
    { mechanic: 'colony', skin: 1, split: 'heldout', bug: 'linear_rates' },
    { mechanic: 'colony', skin: 2, split: 'heldout', bug: null },
    { mechanic: 'threshold', skin: 0, split: 'heldout', bug: 'no_memory' },
    { mechanic: 'threshold', skin: 1, split: 'dev', bug: null },
    { mechanic: 'exchange', skin: 0, split: 'dev', bug: 'allow_debt' },
    { mechanic: 'exchange', skin: 1, split: 'heldout', bug: null },
];

const prompt = (scenario) => [
    'The project already holds an agent-based model (the files you were given) that is meant to implement the specification below. Check the model against the specification, fix whatever does not match it, and change nothing else. If it already matches, leave it as it is.',
    '',
    scenario.spec,
    '',
    interfaceText(scenario),
    '',
    CHECKING_NOTE,
].join('\n');

const makeTest = (c) => {
    const scenario = buildScenario(c.mechanic, c.skin, c.split, {});
    return {
        name: `${scenario.id} ${c.bug ?? 'clean'}`,
        prompt: prompt(scenario),
        additionalParameters: { mode: 'abm', startingModels: startingModels(c.mechanic, MECHANICS[c.mechanic].skins[c.skin], c.bug) },
        expectations: { ...expectationsFor(scenario), bug: c.bug },
    };
};

export const description = () => 'Tests whether an assistant can find and fix the error in an existing agent-based model by checking it against its specification, and leave a correct model alone. The planted errors are ones that keep the model running but change its behavior: a rate used as a probability, a neighborhood missing its diagonal cells, individuals removed from a list while it is being walked, exposure overwritten instead of accumulated, a holding allowed to go negative.';

export const runPlan = (expectations) => candidatePlan(expectations.scenario);

export const evaluate = async function(generatedResponse, expectations) {
    return validateEvaluationResult(gradeRuns(generatedResponse, expectations));
};

export const methodology = () => withFloors('abmErrorFixing', {
    howItWorks: [
        'Each test gives the application a working agent-based model in a project, with the full specification it is meant to implement and the names it must expose. Most of the models carry one planted error that keeps them running but changes their behavior; the rest carry none. The prompt says only to check the model against the specification, fix what does not match and change nothing else, so a clean model and a broken one look alike.',
        `Starting models come in several formats (${Object.keys(FORMATS).join(', ')}), each the same model written the way a modeler in that language would write it, with the same error planted. An application's configuration lists the formats it opens; a test with none of them does not apply to that application and is left out of its score, not failed.`,
        'Grading is by behavior only, exactly as in abmTranslation: the application runs the model it leaves behind, at the base setting and two others, over many seeds, and the runs must match the reference distributions of the correct model. A model still carrying its error fails as "Behavior differs"; a clean model broken by an unneeded change fails the same way. No code is read, so the grading is the same in every format.',
    ],
    criteria: Object.entries(CRITERIA).map(([name, desc]) => ({ name, description: desc })),
    scoring: 'A test passes only with no failure of any kind. The category\'s unit test runs every starting model in every format and requires the clean ones to pass and the planted ones to fail.',
});

export const groups = splitHeldOut({ errorFixing: CASES.map(makeTest) }, (t) => t.expectations.scenario.split === 'heldout');
