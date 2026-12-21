/**
 * The grading every individual-based category shares: does the model the app built expose what the
 * task named, run, reproduce a run from its seed, respond to its parameters, hold individuals, and
 * behave like the reference model?
 *
 * Reads only what the response recorded (`interface` and `runs`, see runPlan.js) and what the test's
 * expectations carry (the scenario and the reference distributions from the committed key), so it
 * needs neither the app nor Python.
 *
 * @module utilities/individualModels/grade
 */

import { summarize, agrees, agreesWithValue, labelOf, STATISTICS } from './stats.js';
import { baseSetting, displayOutput, displayState, displayValue, CANDIDATE_SEEDS } from './scenario.js';

/** Every failure type, with what it means: each category's methodology lists the ones it uses. */
export const CRITERIA = {
    'Interface incomplete': 'The model did not expose, by the names the task gave, every parameter, output and per-individual state the task named.',
    'Run failed': 'A run the harness asked the app for could not be done, or its answer was not in the protocol\'s shape.',
    'Output missing': 'A run did not report an output the task named.',
    'Not reproducible': 'The same seed and parameters gave a different run.',
    'Parameter ignored': 'Setting the named parameters to other values changed nothing, though they change the reference model\'s behavior.',
    'No variation': 'Every seed gave the same run, though the reference model\'s runs vary: the model is not stochastic as specified (for example, an average-rate equation dressed as individuals).',
    'Individuals inconsistent': 'The individuals a run reported are missing, have repeated ids, or do not add up to the aggregate outputs.',
    'Behavior differs': 'A statistic of the model\'s runs (its distribution over seeds) falls outside the band around the reference model\'s.',
};

const displayChecks = (scenario) => scenario.checks.map((c) => ({ ...c, output: displayOutput(scenario, c.output) }));

const sameSeries = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= 1e-9 * Math.max(1, Math.abs(v)));

const interfaceFailures = function(scenario, iface) {
    const wanted = {
        parameters: Object.values(scenario.names.parameters),
        outputs: Object.values(scenario.names.outputs),
        individualStates: Object.values(scenario.names.states),
    };
    if (!iface || typeof iface !== 'object') return [{ type: 'Interface incomplete', details: 'The app reported no interface for the model.' }];
    const missing = [];
    for (const [field, names] of Object.entries(wanted)) {
        const given = new Set((Array.isArray(iface[field]) ? iface[field] : []).map((x) => (typeof x === 'string' ? x : x?.name)));
        for (const n of names) if (!given.has(n)) missing.push(`${field}: ${n}`);
    }
    return missing.length ? [{ type: 'Interface incomplete', details: `Not exposed: ${missing.join('; ')}` }] : [];
};

const individualFailures = function(scenario, runs) {
    const problems = [];
    for (const run of runs) {
        if (!Array.isArray(run.individuals)) {
            problems.push(`${run.key}: no individuals reported`);
            continue;
        }
        const ids = run.individuals.map((i) => String(i.id));
        if (new Set(ids).size !== ids.length) problems.push(`${run.key}: repeated ids`);
        for (const check of scenario.individualChecks) {
            const name = displayOutput(scenario, check.output);
            const series = run.outputs?.[name];
            if (!Array.isArray(series)) continue;
            const reported = series[series.length - 1];
            let counted;
            if (check.rule === 'count') counted = run.individuals.length;
            else if (check.rule === 'countWhere') {
                const state = displayState(scenario, check.state);
                const value = displayValue(scenario, check.state, check.value);
                counted = run.individuals.filter((i) => String(i[state]) === String(value)).length;
            } else {
                const state = displayState(scenario, check.state);
                counted = run.individuals.reduce((a, i) => a + Number(i[state] ?? NaN), 0);
            }
            if (!(Math.abs(counted - reported) <= 1e-6 * Math.max(1, Math.abs(reported)))) {
                problems.push(`${run.key}: \`${name}\` at the end is ${reported}, but the individuals give ${counted}`);
            }
        }
        if (problems.length >= 5) break;
    }
    return problems.length ? [{ type: 'Individuals inconsistent', details: problems.join('\n') }] : [];
};

/**
 * Grade a response's recorded runs against a scenario.
 * @param {Object} response The generated response (`interface`, `runs`)
 * @param {{scenario: Object, reference: Object}} expectations The scenario, and the reference model's
 *   distributions: setting -> `output:statistic` (display names) -> {mean, sd, n}
 * @returns {Array<{type: string, details: string}>} The failures; none means a pass
 */
export const gradeRuns = function(response, expectations) {
    const { scenario, reference } = expectations;
    const failures = [...interfaceFailures(scenario, response?.interface)];
    const runs = Array.isArray(response?.runs) ? response.runs : [];
    if (runs.length === 0) return [...failures, { type: 'Run failed', details: 'No runs were answered.' }];
    const failed = runs.find((r) => r.error);
    if (failed) return [...failures, { type: 'Run failed', details: `${failed.key}: ${failed.error}` }];

    const outputs = Object.values(scenario.names.outputs);
    const missing = outputs.filter((o) => runs.some((r) => !Array.isArray(r.outputs?.[o])));
    if (missing.length) return [...failures, { type: 'Output missing', details: `Not reported: ${missing.join(', ')}` }];

    const base = baseSetting(scenario);
    const repeat = runs.find((r) => r.key === 'repeat');
    const first = runs.find((r) => r.key === `${base}#1`);
    if (repeat && first && !outputs.every((o) => sameSeries(repeat.outputs[o], first.outputs[o]))) {
        failures.push({ type: 'Not reproducible', details: `Seed 1 at the ${base} setting gave two different runs.` });
    }

    const graded = runs.filter((r) => r.key !== 'repeat');
    const settings = Object.keys(scenario.settings);
    if (settings.length > 1) {
        const identical = Array.from({ length: CANDIDATE_SEEDS }, (_, i) => i + 1).every((seed) => {
            const bySetting = settings.map((s) => graded.find((r) => r.key === `${s}#${seed}`)).filter(Boolean);
            return bySetting.every((r) => outputs.every((o) => sameSeries(r.outputs[o], bySetting[0].outputs[o])));
        });
        if (identical) failures.push({ type: 'Parameter ignored', details: `Every setting (${settings.join(', ')}) gave the same runs.` });
    }

    const mine = summarize(settings, displayChecks(scenario), scenario.reportInterval, graded);
    // A stochastic reference shows whether runs should vary; a deterministic one (a stock-and-flow
    // model) cannot, and the expectations say so instead.
    const varies = expectations.mustVary === true || Object.values(reference[scenario.varianceSetting] ?? {}).some((d) => d.sd > 0);
    const candidateVaries = Object.values(mine[scenario.varianceSetting] ?? {}).some((d) => d.sd > 0);
    if (varies && !candidateVaries) {
        failures.push({ type: 'No variation', details: `Every seed at the ${scenario.varianceSetting} setting gave the same values of every checked statistic.` });
    }

    failures.push(...individualFailures(scenario, graded.filter((r) => r.setting === scenario.individualsSetting)));

    // Behavior is compared at the settings the reference has: a distribution (a stochastic
    // reference) or a single value (a deterministic one).
    const off = [];
    for (const setting of Object.keys(reference)) {
        for (const check of displayChecks(scenario)) {
            const label = labelOf(check);
            const ref = reference[setting]?.[label];
            const cand = mine[setting]?.[label];
            if (!ref || !cand) continue;
            const expected = 'value' in ref ? ref.value : ref.mean;
            const verdict = 'value' in ref ? agreesWithValue(ref.value, cand, check) : agrees(ref, cand, check);
            if (!verdict.agrees) {
                off.push(`${setting} ${label}: ${cand.mean.toPrecision(4)} (reference ${expected.toPrecision(4)}, band ±${verdict.band.toPrecision(3)})`);
            }
        }
    }
    if (off.length) failures.push({ type: 'Behavior differs', details: off.join('\n') });
    return failures;
};

/**
 * The reference distributions for a scenario's variant, from reference answers in display names.
 * @param {Object} scenario
 * @param {Object<string, Array<{outputs: Object}>>} answersBySetting setting -> answers
 * @returns {Object} setting -> `output:statistic` -> {mean, sd, n}
 */
export const referenceDistributions = function(scenario, answersBySetting) {
    const runs = Object.entries(answersBySetting).flatMap(([setting, answers]) => answers.map((a) => ({ setting, outputs: a.outputs })));
    return summarize(Object.keys(scenario.settings), displayChecks(scenario), scenario.reportInterval, runs);
};

export { STATISTICS };
