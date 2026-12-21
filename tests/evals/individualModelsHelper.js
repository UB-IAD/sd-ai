/**
 * Test helpers for the individual-based categories: the response an app would give if the model it
 * built behaved exactly like one of the harness's reference variants.
 */
import { runReference } from '../../evals/utilities/individualModels/referenceRunner.js';
import { candidatePlan, toDisplay } from '../../evals/utilities/individualModels/scenario.js';

/** The interface an app reports when it exposes every name the scenario asks for. */
export const fullInterface = (scenario) => ({
    parameters: Object.values(scenario.names.parameters),
    outputs: Object.values(scenario.names.outputs),
    individualStates: Object.values(scenario.names.states),
});

/**
 * The response of an app whose model is the given reference variant: its interface and the runs the
 * category's plan asks for, answered by the reference at the candidate's seeds.
 * @param {Object} scenario A scenario (expectations.scenario)
 * @param {string} variant 'correct' or a planted error
 */
export const referenceResponse = async function(scenario, variant) {
    const plan = candidatePlan(scenario);
    const answers = await runReference(scenario.mechanic, variant, plan.map((p) => ({
        seed: p.seed, stopTime: p.stopTime, reportInterval: p.reportInterval,
        parameters: scenario.settings[p.setting], individuals: p.individuals,
    })));
    const runs = plan.map((p, i) => ({ ...p, ...toDisplay(scenario, answers[i]) }));
    return { model: { variables: [] }, interface: fullInterface(scenario), runs };
};
