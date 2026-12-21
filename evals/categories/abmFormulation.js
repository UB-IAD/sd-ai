/**
 * abmFormulation: the rules of an agent-based model that are easy to formulate wrongly.
 *
 * Each test specifies a mechanic (evals/utilities/individualModels/mechanics.js) whose behavior
 * turns on one formulation choice: turning a continuous-time rate into a per-period probability,
 * whether individuals act on the state at the start of a period or one at a time, which cells are
 * neighbors, whether exposure accumulates, whether a holding can go negative, when newborns join.
 * The reference model with that choice made wrongly (its trap) behaves measurably differently
 * from the correct one at the settings used; tests/evals/categories/abmFormulation.test.js checks
 * that it fails.
 *
 * The ordinary groups state the rule in modeling terms. The hard groups state only what it means
 * in the domain's words, so the modeler has to work out the formulation.
 *
 * @module categories/abmFormulation
 */

import { validateEvaluationResult } from '../evaluationSchema.js';
import { splitHeldOut } from '../utilities/heldOut.js';
import { withFloors } from '../floors/statement.js';
import { MECHANICS } from '../utilities/individualModels/mechanics.js';
import { candidatePlan, CANDIDATE_SEEDS } from '../utilities/individualModels/scenario.js';
import { gradeRuns, CRITERIA } from '../utilities/individualModels/grade.js';
import { buildScenario, buildPrompt, expectationsFor } from './abmData/scenarios.js';

/** Each mechanic's first trap is tested on its third skin (dev), its second on its fourth (held out). */
const PLACEMENT = [[2, 'dev'], [3, 'heldout']];

/** Every test's case: a mechanic, a trap, the skin and split, and how the trap's rule is phrased. */
export const cases = Object.keys(MECHANICS).flatMap((mechanic) => MECHANICS[mechanic].traps.flatMap((trap, i) => {
    const [skin, split] = PLACEMENT[i];
    return ['explicit', 'indirect'].map((phrasing) => ({
        mechanic, trap, phrasing, split,
        scenario: buildScenario(mechanic, skin, split, { [trap]: phrasing }),
    }));
}));

const makeTest = (c) => ({
    name: `${c.scenario.id} ${c.trap}${c.phrasing === 'indirect' ? ' hard' : ''}`,
    prompt: buildPrompt(c.scenario),
    additionalParameters: { mode: 'abm' },
    expectations: { ...expectationsFor(c.scenario), trap: c.trap },
});

export const description = () => 'Tests whether an assistant formulates the rules of an agent-based model correctly where a plausible formulation is wrong: converting a continuous-time rate into a per-period probability, updating individuals synchronously or one at a time as specified, the neighborhood on a grid, whether exposure accumulates over time, whether a holding can go negative, and when newborns join. The hard groups state each rule only by what it means in the domain, not by its formulation.';

export const runPlan = (expectations) => candidatePlan(expectations.scenario);

export const evaluate = async function(generatedResponse, expectations) {
    return validateEvaluationResult(gradeRuns(generatedResponse, expectations));
};

export const methodology = () => withFloors('abmFormulation', {
    howItWorks: [
        'Each test specifies a complete agent-based model, as abmTranslation does, but one whose behavior turns on a single formulation choice, its trap: a rate stated as a continuous-time rate that must become the per-period probability 1 - exp(-rate) rather than the rate itself; individuals that must act on the state as it stood at the start of the period, or one at a time in a fresh random order; a neighborhood that includes the diagonal cells; exposure that accumulates over periods; a holding that cannot go negative; newborns that join only at the end of the period.',
        'The harness keeps a reference implementation of each mechanic with the trap formulated wrongly. The category\'s own unit test runs it through the grader and requires it to fail, so every test separates the right formulation from that wrong one at the settings used.',
        'Ordinary groups state the rule in modeling terms (for example "with probability 1 - exp(-1/duration)", or "every individual decides from the state at the start of the period (synchronous updating)"). The hard groups state only what the rule means ("at a continuous-time rate of 1/duration per period", "everyone\'s decisions are made at the same moment", "nobody can hand over tokens it does not have"), so the modeler must recognize the formulation the words require.',
        `Runs and grading are those of abmTranslation: ${CANDIDATE_SEEDS} seeded runs at each of three settings, done by the application and compared with the reference distributions, plus the checks that the model exposes what it was asked to, reproduces a run from its seed, responds to its parameters and holds individuals.`,
    ],
    criteria: Object.entries(CRITERIA).map(([name, desc]) => ({ name, description: desc })),
    scoring: 'A test passes only with no failure of any kind. A model that falls into the trap fails as "Behavior differs", the failure\'s details showing which statistics moved and by how much.',
});

const rawGroups = {
    formulation: cases.filter((c) => c.phrasing === 'explicit').map(makeTest),
    formulationHard: cases.filter((c) => c.phrasing === 'indirect').map(makeTest),
};

export const groups = splitHeldOut(rawGroups, (t) => t.expectations.scenario.split === 'heldout');
