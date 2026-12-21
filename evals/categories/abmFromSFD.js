/**
 * abmFromSFD: build the individual-level version of a stock-and-flow model.
 *
 * Each test hands the app a stock-and-flow model (as the session's starting model, and written out
 * in the prompt) and asks for an agent-based model whose behavior at a large population
 * reproduces it. The answer key is the SFD itself, simulated at a fine time step (abmData/
 * sfdKeys.json); the app's model is run by the app, at two large-population settings to compare and
 * one small one to see that it is stochastic and holds individuals.
 *
 * The hard group's SFDs contain a third-order delay (DELAY3): its individual-level version is a
 * stay with an Erlang-3 distribution (three stages in sequence), not one exponential stay, and the
 * two behave differently. The category's unit test runs the harness's own individual-level
 * versions (individualModels/reference/fromsfd.py) and requires the right one to pass and the
 * exponential one to fail.
 *
 * @module categories/abmFromSFD
 */

import { validateEvaluationResult } from '../evaluationSchema.js';
import { splitHeldOut } from '../utilities/heldOut.js';
import { withFloors } from '../floors/statement.js';
import { candidatePlan, interfaceText, CANDIDATE_SEEDS } from '../utilities/individualModels/scenario.js';
import { gradeRuns, CRITERIA } from '../utilities/individualModels/grade.js';
import { CHECKING_NOTE, loadSfdKeys, displayLabels } from './abmData/scenarios.js';
import { SFDS, buildSfd, SFD_DT, KEY_DT } from './abmData/sfds.js';

/** An SFD written out as equations, the way a modeler would read it off the diagram. */
export const equationsText = function(model) {
    const lines = [];
    for (const v of model.variables.filter((x) => x.type === 'stock')) {
        const net = [...(v.inflows ?? []), ...(v.outflows ?? []).map((o) => `- ${o}`)].join(' + ').replace(/\+ -/g, '-');
        lines.push(`- stock ${v.name}: d(${v.name})/dt = ${net}; initial value ${v.equation}`);
    }
    for (const v of model.variables.filter((x) => x.type === 'flow')) lines.push(`- flow ${v.name} = ${v.equation}`);
    for (const v of model.variables.filter((x) => x.type === 'variable')) lines.push(`- constant ${v.name} = ${v.equation}`);
    lines.push(`- time: from ${model.specs.startTime} to ${model.specs.stopTime} ${model.specs.timeUnits}, Euler integration with DT = ${model.specs.dt}. DELAY3(input, delay, initial) is a third-order material delay: three stocks in sequence, each drained at 3/delay of its contents, starting with initial x delay / 3 in each.`);
    return lines.join('\n');
};

/** Every test's scenario, in the shape the shared grader reads. */
export const scenarios = Object.entries(SFDS).flatMap(([key, sfd]) => sfd.skins.map((skin) => {
    const constants = Object.keys(sfd.settings[sfd.compare[0]]);
    const scenario = {
        id: skin.id, split: skin.split, mechanic: `sfd:${sfd.reference}`, sfd: key, hard: sfd.hard,
        names: {
            parameters: Object.fromEntries(constants.map((c) => [c, skin.names[c]])),
            outputs: Object.fromEntries(sfd.stocks.map((s) => [s, skin.names[s]])),
            states: Object.fromEntries(Object.keys(sfd.states).map((s) => [s, skin.names[s]])),
            values: skin.values ?? {},
        },
        stopTime: sfd.stopTime, reportInterval: sfd.reportInterval,
        settings: sfd.settings,
        individualsSetting: sfd.individualsSetting, varianceSetting: sfd.varianceSetting,
        checks: sfd.checks, individualChecks: sfd.individualChecks,
    };
    return { scenario, skin, model: buildSfd(key, skin, sfd.compare[0]) };
}));

const prompt = (s) => [
    `${s.skin.setting} The stock-and-flow model below (also the session's starting model) describes it in aggregate. Build a standalone agent-based model of the same system, with every ${s.skin.noun} represented as an individual, whose average behavior over many runs at a large population reproduces the stock-and-flow model's behavior over time. Step it at the stock-and-flow model's DT (${SFD_DT} ${s.model.specs.timeUnits}) or finer.`,
    '',
    'The stock-and-flow model:',
    equationsText(s.model),
    '',
    interfaceText(s.scenario),
    '',
    CHECKING_NOTE,
].join('\n');

const makeTest = (s) => ({
    name: `${s.scenario.id} from SFD`,
    prompt: prompt(s),
    currentModel: s.model,
    additionalParameters: { mode: 'abm' },
    expectations: {
        scenario: s.scenario,
        reference: displayLabels(s.scenario, loadSfdKeys()[s.scenario.sfd] ?? {}),
        // the reference is deterministic, so it cannot show that runs should vary; individuals do
        mustVary: true,
    },
});

export const description = () => 'Tests whether an assistant can turn a stock-and-flow model into the agent-based model it aggregates: individuals whose rules, at a large population, reproduce the stock-and-flow model\'s behavior over time, and which vary from run to run at a small one. The hard group\'s models contain a third-order delay, whose individual-level version is an Erlang-distributed stay, not an exponential one.';

export const runPlan = (expectations) => candidatePlan(expectations.scenario);

export const evaluate = async function(generatedResponse, expectations) {
    return validateEvaluationResult(gradeRuns(generatedResponse, expectations));
};

export const methodology = () => withFloors('abmFromSFD', {
    howItWorks: [
        'Each test gives the application a small stock-and-flow model, as the session\'s starting model and written out as equations in the prompt: product diffusion, an epidemic, a pipeline of items that each stay a while, and an epidemic whose recovery comes after a third-order delay. It asks for an agent-based model of the same system with every individual represented, exposing the stock-and-flow model\'s constants as parameters and its stocks as outputs.',
        `The answer key is the stock-and-flow model itself, simulated at a time step of ${KEY_DT} so that it stands for its continuous behavior. The application runs its agent-based model ${CANDIDATE_SEEDS} times at each of two large-population settings (the base values and one other), and the mean of each checked statistic (values at given times, a peak and when it comes, a final value) must be within ${10}% of the stock-and-flow model's, or within the check's absolute floor or three standard errors of the runs, whichever is widest. The prompt asks for a step no coarser than the stock-and-flow model's, so the comparison measures the formulation and not the step size.`,
        'A third, small-population setting is run to check that the model is stochastic (its runs vary) and that its individuals add up to its outputs: a stock-and-flow model relabeled as individuals fails there.',
        'Hard group: the models contain DELAY3. Its individual-level version is a stay made of three exponential stages in sequence (an Erlang-3 distribution) with the delay as its mean. A single exponential stay with the same mean starts emptying at once and fails. The category\'s unit test runs the harness\'s own individual-level versions and requires the Erlang one, stepped with either exact or Euler probabilities, to pass and the exponential one to fail.',
    ],
    criteria: Object.entries(CRITERIA).map(([name, desc]) => ({ name, description: desc })),
    scoring: 'A test passes only with no failure of any kind.',
});

const rawGroups = {
    fromSFD: scenarios.filter((s) => !s.scenario.hard).map(makeTest),
    fromSFDHard: scenarios.filter((s) => s.scenario.hard).map(makeTest),
};

export const groups = splitHeldOut(rawGroups, (t) => t.expectations.scenario.split === 'heldout');
