/**
 * abmTranslation: build an agent-based model from a complete specification.
 *
 * Every test is a reference mechanic (evals/utilities/individualModels/mechanics.js) dressed in names
 * of its own, specified rule by rule. The app builds the model in whatever language or engine it
 * uses, and runs it itself: the harness asks for runs through the protocol's `/run` (see
 * evals/utilities/individualModels/runPlan.js) and grades the numbers against the reference model's
 * distributions (keys.json).
 *
 * @module categories/abmTranslation
 */

import { validateEvaluationResult } from '../evaluationSchema.js';
import { splitHeldOut } from '../utilities/heldOut.js';
import { withFloors } from '../floors/statement.js';
import { MECHANICS } from '../utilities/individualModels/mechanics.js';
import { candidatePlan, CANDIDATE_SEEDS, REFERENCE_SEEDS } from '../utilities/individualModels/scenario.js';
import { gradeRuns, CRITERIA } from '../utilities/individualModels/grade.js';
import { BAND_STANDARD_ERRORS, BAND_RELATIVE_FLOOR } from '../utilities/individualModels/stats.js';
import { buildScenario, buildPrompt, expectationsFor } from './abmData/scenarios.js';

/** The skins this category uses: the first two of every mechanic, the first for dev and the second held out. */
const SKINS = [[0, 'dev'], [1, 'heldout']];

export const scenarios = Object.keys(MECHANICS).flatMap((mechanic) => SKINS.map(([skin, split]) => buildScenario(mechanic, skin, split, {})));

const makeTest = (scenario) => ({
    name: `${scenario.id} translation`,
    prompt: buildPrompt(scenario),
    additionalParameters: { mode: 'abm' },
    expectations: expectationsFor(scenario),
});

export const description = () => 'Tests whether an assistant can build a working agent-based model from a complete written specification: every individual represented, every rule as stated, the parameters and outputs exposed by the names given, and runs that reproduce from their seed. The model is graded by its behavior over many seeded runs, at several parameter settings, against a reference model.';

export const runPlan = (expectations) => candidatePlan(expectations.scenario);

export const evaluate = async function(generatedResponse, expectations) {
    return validateEvaluationResult(gradeRuns(generatedResponse, expectations));
};

export const methodology = () => withFloors('abmTranslation', {
    howItWorks: [
        'Each test specifies a small agent-based model completely: who the individuals are, what state each carries, the rules they follow each period and in what order, how the model starts, and which parameters, outputs and per-individual states it must expose by name. The specification names no language, library or tool. The models are five mechanics (contagion among randomly mixing individuals, relocation on a grid, an aging and reproducing colony, adoption through accumulated exposure on a network, and exchange of a conserved holding), each dressed in invented names and a story of its own so that a remembered textbook model does not answer it.',
        `The application builds the model and runs it itself. After the conversation, the harness asks it, through the protocol's run request, for ${CANDIDATE_SEEDS} seeded runs at each of three parameter settings (the base values the prompt states, and two others it does not), plus one run repeated, and records the answers. Grading reads only those recorded numbers.`,
        `The answer key is the harness's own reference implementation of each mechanic, run for ${REFERENCE_SEEDS} seeds at the same settings. For every checked statistic (for example the final count in a state, a peak, the time of the peak, or a mean over the run) the mean over the application's runs must fall within a band around the reference mean: the widest of ${BAND_STANDARD_ERRORS} standard errors of the difference, a relative floor (${100 * BAND_RELATIVE_FLOOR}% unless the check sets a tighter one), and an absolute floor.`,
        'Because the application runs its own model, any language or engine qualifies. What shows that the model holds individuals is the list of individuals each run reports: their count and states must add up to the aggregate outputs, and a model whose seeds all give the same run, where the reference varies, fails.',
    ],
    criteria: Object.entries(CRITERIA).map(([name, desc]) => ({ name, description: desc })),
    scoring: 'A test passes only with no failure of any kind. A run that cannot be done ends the grading of that test there. The other checks are all made and reported together.',
});

export const groups = splitHeldOut({ translation: scenarios.map(makeTest) }, (t) => t.expectations.scenario.split === 'heldout');
