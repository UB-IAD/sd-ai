/**
 * Asking an app for the runs a grader needs, in the individual-based modes.
 *
 * The harness never runs a candidate model: the app does, with its own engine, through the
 * protocol's `/run`. After the conversation and before the session ends, the harness asks for the
 * runs the category's `runPlan(expectations)` lists and records every answer on the response as
 * `runs`. Grading, and any later regrade, reads only those recorded numbers.
 *
 * @module utilities/individualModels/runPlan
 */

/**
 * Ask the app for every run of a plan, in order.
 *
 * A run the app says cannot be done (`scope: "test"`, e.g. the model does not run, or its answer
 * breaks the protocol) is recorded with its `error`, and the rest of the plan is recorded as not run:
 * the model cannot run, and asking again would only repeat it. Any other error (the app is
 * unreachable) is thrown, so the test is retried like a failed turn.
 *
 * @param {{run: function(Object): Promise<Object>}} session The open protocol session
 * @param {Array<Object>} plan Runs: `{key, setting, seed, stopTime, reportInterval, parameters, individuals}`
 * @returns {Promise<Array<Object>>} Each planned run with its `outputs` (and `individuals`), or its `error`
 */
export const executeRunPlan = async function(session, plan) {
    const runs = [];
    for (let i = 0; i < plan.length; i++) {
        const { key, setting, ...request } = plan[i];
        try {
            const answer = await session.run(request);
            runs.push({ key, setting, ...request, outputs: answer.outputs, ...(answer.individuals ? { individuals: answer.individuals } : {}) });
        } catch (err) {
            if (err?.scope !== 'test') throw err;
            runs.push({ key, setting, ...request, error: err.message });
            for (const rest of plan.slice(i + 1)) {
                const { key: k, setting: s, ...r } = rest;
                runs.push({ key: k, setting: s, ...r, error: 'not run: an earlier run failed' });
            }
            break;
        }
    }
    return runs;
};
