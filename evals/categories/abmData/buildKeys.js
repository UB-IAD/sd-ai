/**
 * Builds keys.json: the reference distributions of every mechanic, for its correct formulation and
 * every planted error, at every setting. Run after changing a reference model, a mechanic's settings
 * or checks, or the seed counts:
 *
 *   node evals/categories/abmData/buildKeys.js
 *
 * Generic names throughout; scenarios translate them (scenarios.js referenceFor).
 */

import fs from 'fs';
import { MECHANICS } from '../../utilities/individualModels/mechanics.js';
import { runReference } from '../../utilities/individualModels/referenceRunner.js';
import { referenceRequests, REFERENCE_SEEDS, REFERENCE_SEED_BASE } from '../../utilities/individualModels/scenario.js';
import { summarize } from '../../utilities/individualModels/stats.js';
import { STATISTICS, labelOf } from '../../utilities/individualModels/stats.js';
import { simulateModel } from '../../utilities/simulateModel.js';
import { KEYS_FILE, SFD_KEYS_FILE } from './scenarios.js';
import { BUG_VARIANTS } from './bugs.js';
import { SFDS, buildSfd, KEY_DT } from './sfds.js';

/**
 * The reference distributions of one mechanic's variant.
 * @param {string} mechanic
 * @param {string} variant
 * @returns {Promise<Object>} setting -> `output:statistic` -> {mean, sd, n}
 */
export const distributionsFor = async function(mechanic, variant) {
    const m = MECHANICS[mechanic];
    const scenario = { ...m, settings: m.settings };
    const runs = [];
    for (const setting of Object.keys(m.settings)) {
        const answers = await runReference(mechanic, variant, referenceRequests(scenario, setting, REFERENCE_SEEDS, REFERENCE_SEED_BASE, false));
        runs.push(...answers.map((a) => ({ setting, outputs: a.outputs })));
    }
    return summarize(Object.keys(m.settings), m.checks, m.reportInterval, runs);
};

/** Every variant keys.json holds for a mechanic. */
export const variantsOf = (mechanic) => ['correct', ...MECHANICS[mechanic].traps, ...(BUG_VARIANTS[mechanic] ?? [])];

export const buildKeys = async function() {
    const out = {};
    for (const mechanic of Object.keys(MECHANICS)) {
        out[mechanic] = {};
        for (const variant of variantsOf(mechanic)) out[mechanic][variant] = await distributionsFor(mechanic, variant);
    }
    return out;
};

/**
 * The answer key of one abmFromSFD model: the value of every checked statistic at every compared
 * setting, from the SFD simulated at KEY_DT (its continuous behavior), in generic names.
 * @param {string} key A key of SFDS
 * @returns {Promise<Object>} setting -> label -> {value}
 */
export const sfdValuesFor = async function(key) {
    const sfd = SFDS[key];
    const skin = sfd.skins[0];
    const out = {};
    for (const setting of sfd.compare) {
        const model = buildSfd(key, skin, setting);
        model.specs.dt = KEY_DT;
        const sim = await simulateModel(model, sfd.stocks.map((s) => skin.names[s]), {});
        if (!sim.ok) throw new Error(`${key} at ${setting} did not simulate: ${sim.error}`);
        const at = sim.time.map((t, i) => [t, i]).filter(([t]) => Math.abs(t / sfd.reportInterval - Math.round(t / sfd.reportInterval)) < 1e-9).map(([, i]) => i);
        out[setting] = {};
        for (const check of sfd.checks) {
            const series = at.map((i) => sim.series[skin.names[check.output]][i]);
            out[setting][labelOf(check)] = { value: STATISTICS[check.statistic](series, check, sfd.reportInterval) };
        }
    }
    return out;
};

export const buildSfdKeys = async function() {
    const out = {};
    for (const key of Object.keys(SFDS)) out[key] = await sfdValuesFor(key);
    return out;
};

if (process.argv[1] && process.argv[1].endsWith('buildKeys.js')) {
    const keys = await buildKeys();
    fs.writeFileSync(KEYS_FILE, JSON.stringify(keys, null, 1) + '\n');
    fs.writeFileSync(SFD_KEYS_FILE, JSON.stringify(await buildSfdKeys(), null, 1) + '\n');
}
