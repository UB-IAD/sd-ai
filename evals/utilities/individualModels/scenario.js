/**
 * Individual-based scenarios: one of the reference models (a mechanic) dressed in names and a story
 * of its own, with the parameter settings it is run at, the statistics a candidate must reproduce,
 * and the per-individual checks that show the model really holds individuals.
 *
 * A scenario is written in the reference's generic names (`settings`, `checks` and `individualChecks`
 * use them) and carries `names`, the display names its prompt uses. Everything the app sees and
 * answers is in display names; this module translates.
 *
 *   {
 *     id, split: 'dev' | 'heldout', mechanic, variant (the correct one, normally 'correct'),
 *     names: { parameters: {generic: display}, outputs: {generic: display},
 *              states: {generic: display}, values: {genericState: {genericValue: displayValue}} },
 *     stopTime, reportInterval,
 *     settings: { name: {generic parameter: value} },   // the first is the base setting
 *     individualsSetting, varianceSetting,              // which setting each of those checks uses
 *     checks: [{ output, statistic, abs }],             // statistics compared with the reference
 *     individualChecks: [{ output, rule: 'count' } | { output, rule: 'countWhere', state, value } | { output, rule: 'sum', state }]
 *   }
 *
 * @module utilities/individualModels/scenario
 */

/** Runs per setting a candidate is asked for. */
export const CANDIDATE_SEEDS = 20;
/** Runs per setting the reference distribution is built from. */
export const REFERENCE_SEEDS = 100;
/** Reference seeds start here, so they never coincide with the candidate's. */
export const REFERENCE_SEED_BASE = 100000;

const rename = (obj, map) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [map[k] ?? k, v]));

/** A setting's parameters, in display names. */
export const displayParameters = (scenario, setting) => rename(scenario.settings[setting], scenario.names.parameters);

/** The base setting: the first one listed. */
export const baseSetting = (scenario) => Object.keys(scenario.settings)[0];

/**
 * An answer from a reference model, translated into the scenario's display names.
 * @param {Object} scenario
 * @param {{outputs: Object, individuals?: Array<Object>}} answer In generic names
 * @returns {{outputs: Object, individuals?: Array<Object>}} In display names
 */
export const toDisplay = function(scenario, answer) {
    const out = { outputs: rename(answer.outputs, scenario.names.outputs) };
    if (answer.individuals) {
        out.individuals = answer.individuals.map((ind) => Object.fromEntries(Object.entries(ind).map(([k, v]) => {
            const values = scenario.names.values?.[k];
            return [k === 'id' ? 'id' : (scenario.names.states[k] ?? k), values && values[v] !== undefined ? values[v] : v];
        })));
    }
    return out;
};

/**
 * The runs a candidate is asked for: CANDIDATE_SEEDS seeds at every setting (with each
 * individual's state asked for at the individuals setting), and the base setting's first seed once
 * more, to see that a seed reproduces its run.
 * @param {Object} scenario
 * @returns {Array<{key: string, setting: string, seed: number, stopTime: number, reportInterval: number, parameters: Object, individuals: boolean}>}
 */
export const candidatePlan = function(scenario) {
    const plan = [];
    for (const setting of Object.keys(scenario.settings)) {
        for (let seed = 1; seed <= CANDIDATE_SEEDS; seed++) {
            plan.push({
                key: `${setting}#${seed}`, setting, seed,
                stopTime: scenario.stopTime, reportInterval: scenario.reportInterval,
                parameters: displayParameters(scenario, setting),
                individuals: setting === scenario.individualsSetting,
            });
        }
    }
    const base = baseSetting(scenario);
    plan.push({ key: 'repeat', setting: base, seed: 1, stopTime: scenario.stopTime, reportInterval: scenario.reportInterval, parameters: displayParameters(scenario, base), individuals: false });
    return plan;
};

/**
 * The reference model's requests for one setting, in generic names.
 * @param {Object} scenario
 * @param {string} setting
 * @param {number} count How many seeds
 * @param {number} firstSeed The first seed
 * @param {boolean} individuals Whether to report each individual
 */
export const referenceRequests = function(scenario, setting, count, firstSeed, individuals) {
    return Array.from({ length: count }, (_, i) => ({
        seed: firstSeed + i, stopTime: scenario.stopTime, reportInterval: scenario.reportInterval,
        parameters: scenario.settings[setting], individuals,
    }));
};

/** A check's output, in display names. */
export const displayOutput = (scenario, generic) => scenario.names.outputs[generic] ?? generic;
/** A state's name, in display names. */
export const displayState = (scenario, generic) => scenario.names.states[generic] ?? generic;
/** A state's value, in display names. */
export const displayValue = (scenario, state, value) => scenario.names.values?.[state]?.[value] ?? value;

/** The interface block every prompt ends with: what the model must expose and report. */
export const interfaceText = function(scenario) {
    const params = Object.entries(scenario.settings[baseSetting(scenario)])
        .map(([g, v]) => `\`${scenario.names.parameters[g]}\` (${v})`).join(', ');
    const outputs = Object.values(scenario.names.outputs).map((n) => `\`${n}\``).join(', ');
    const states = Object.values(scenario.names.states).map((n) => `\`${n}\``).join(', ');
    return [
        'What the model must expose, by exactly these names:',
        `- parameters (with their base values): ${params}. Each run may set any of them.`,
        `- outputs, reported at times 0, ${scenario.reportInterval}, ${2 * scenario.reportInterval}, ..., ${scenario.stopTime}: ${outputs}.`,
        `- for each individual alive at the end of a run: an \`id\` and ${states}.`,
        '- all randomness must come from the run\'s seed, so the same seed and parameters always give the same run.',
    ].join('\n');
};
