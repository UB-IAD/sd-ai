/**
 * The individual-based scenarios the abm* categories share: a mechanic (evals/utilities/
 * individualModels/mechanics.js) in one of its skins, with its specification phrased for the task,
 * and its reference distributions from the committed key (keys.json, built by buildKeys.js).
 *
 * @module categories/abmData/scenarios
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { MECHANICS } from '../../utilities/individualModels/mechanics.js';
import { interfaceText } from '../../utilities/individualModels/scenario.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const KEYS_FILE = path.join(here, 'keys.json');
export const SFD_KEYS_FILE = path.join(here, 'sfdKeys.json');

let sfdKeys = null;
/** The committed abmFromSFD answer keys: model -> setting -> label -> {value}, in generic names. */
export const loadSfdKeys = function() {
    if (sfdKeys === null) sfdKeys = fs.existsSync(SFD_KEYS_FILE) ? JSON.parse(fs.readFileSync(SFD_KEYS_FILE, 'utf8')) : {};
    return sfdKeys;
};

/** Rename a key's generic `output:statistic` labels into a scenario's display names. */
export const displayLabels = (scenario, bySetting) => Object.fromEntries(Object.entries(bySetting).map(([setting, stats]) => [setting, Object.fromEntries(
    Object.entries(stats).map(([label, d]) => {
        const [output, statistic] = label.split(':');
        return [`${scenario.names.outputs[output] ?? output}:${statistic}`, d];
    })
)]));

let keys = null;
/** The committed reference distributions: mechanic -> variant -> setting -> `output:statistic` -> {mean, sd, n}, in generic names. */
export const loadKeys = function() {
    if (keys === null) keys = fs.existsSync(KEYS_FILE) ? JSON.parse(fs.readFileSync(KEYS_FILE, 'utf8')) : {};
    return keys;
};

/**
 * A scenario: a mechanic in one of its skins.
 * @param {string} mechanic A key of MECHANICS
 * @param {number} skinIndex Which of the mechanic's skins
 * @param {string} split 'dev' or 'heldout'
 * @param {Object<string, string>} phrasing For each trap, 'explicit' or 'indirect' (unlisted traps are explicit)
 * @returns {Object} The scenario, with its `spec`
 */
export const buildScenario = function(mechanic, skinIndex, split, phrasing) {
    const m = MECHANICS[mechanic];
    const skin = m.skins[skinIndex];
    return {
        id: skin.id,
        split,
        mechanic,
        names: { parameters: skin.parameters, outputs: skin.outputs, states: skin.states, values: skin.values ?? {} },
        stopTime: m.stopTime,
        reportInterval: m.reportInterval,
        settings: m.settings,
        individualsSetting: m.individualsSetting,
        varianceSetting: m.varianceSetting,
        checks: m.checks,
        individualChecks: m.individualChecks,
        spec: m.spec(skin, { stopTime: m.stopTime, reportInterval: m.reportInterval }, phrasing),
    };
};

/**
 * A variant's reference distributions in the scenario's display names.
 * @param {Object} scenario
 * @param {string} variant 'correct' or a planted error
 * @returns {Object} setting -> `output:statistic` -> {mean, sd, n}
 */
export const referenceFor = function(scenario, variant) {
    const generic = loadKeys()[scenario.mechanic]?.[variant];
    if (!generic) return null;
    return displayLabels(scenario, generic);
};

/** What the expectations of every abm test carry: the scenario (without its prose) and the reference. */
export const expectationsFor = function(scenario) {
    const { spec, ...rest } = scenario;
    return { scenario: rest, reference: referenceFor(scenario, 'correct') };
};

/** The closing paragraph every abm prompt shares: how the model will be checked. */
export const CHECKING_NOTE = 'The model will be run many times, with different seeds and with the parameters set to other values, and its runs compared with what the specification implies. Follow the specification exactly; do not add mechanisms it does not describe.';

/** The prompt for building a scenario's model from its specification. */
export const buildPrompt = function(scenario) {
    return [
        'Build a standalone agent-based model, with every individual represented, from this specification.',
        '',
        scenario.spec,
        '',
        interfaceText(scenario),
        '',
        CHECKING_NOTE,
    ].join('\n');
};
