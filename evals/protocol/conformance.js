/**
 * Check an application's implementation of the BEAMS app protocol (evals/protocol/SPEC.md).
 *
 *   node evals/protocol/conformance.js http://127.0.0.1:7777 ['{"assistant":"some-id"}'] [--abm]
 *
 * The optional second argument is a JSON object merged into setup.parameters, for an app whose
 * config chooses something (which assistant to run, say).
 *
 * Nothing is graded and the harness spends nothing: no AI is called on this side. The app's
 * assistant answers four short prompts over three sessions, so this costs whatever four small
 * turns cost the app:
 * - a causal loop diagram session of two messages: the first carries `setup`, the second does not
 * - a stock-and-flow session that starts from a small model (a stock, two flows, a lookup) and asks
 *   the assistant to leave it as it is: the model must come back intact, convert to XMILE and, when
 *   python with PySD is available, simulate the way the graders simulate it
 * - a discussion session (`sfd-discuss`) about the same model: the model must come back unchanged
 * - a message for a session the app has never seen, with no `setup`: must be refused with the
 *   protocol's error shape
 * - `/end`, also for a session that is already over
 * - with --abm, for an app that builds agent-based models: an `abm` session asking for the smallest
 *   one (individuals that each count up by one every period), whose `interface` must bind the names
 *   given and whose `/run` answers must have the protocol's shape, reproduce a run from its seed,
 *   take a parameter set in the request, and report individuals that add up to the output
 * Problems fail the check. A missing `cost` or `about` is only a warning: the run works without
 * them, but its cost is then a lower bound and its results do not say what answered.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { openSession, checkTurn, postRaw, reportPoints } from './client.js';
import SDJsonToXMILE from '../../utilities/SDJsonToXMILE.js';
import PySDSimulator from '../utilities/simulator/PySDSimulator.js';

/** The starting model of the stock-and-flow and discussion sessions. Valid sd-json (see sd-json.schema.json). */
export const CONFORMANCE_SFD_MODEL = {
    variables: [
        { name: 'Population', type: 'stock', equation: '100', inflows: ['births'], outflows: ['deaths'], units: 'people', documentation: 'People alive.' },
        { name: 'births', type: 'flow', equation: 'Population * birth fraction', uniflow: true, units: 'people/year' },
        { name: 'deaths', type: 'flow', equation: 'Population * death fraction', uniflow: true, units: 'people/year' },
        { name: 'birth fraction', type: 'variable', equation: 'Population', units: '1/year', documentation: 'Falls as the population grows.', graphicalFunction: { points: [{ x: 0, y: 0.1 }, { x: 500, y: 0.06 }, { x: 1000, y: 0.02 }] } },
        { name: 'death fraction', type: 'variable', equation: '0.05', units: '1/year' }
    ],
    relationships: [
        { from: 'births', to: 'Population', polarity: '+' },
        { from: 'deaths', to: 'Population', polarity: '-' },
        { from: 'Population', to: 'births', polarity: '+' },
        { from: 'birth fraction', to: 'births', polarity: '+' },
        { from: 'Population', to: 'birth fraction', polarity: '-' },
        { from: 'Population', to: 'deaths', polarity: '+' },
        { from: 'death fraction', to: 'deaths', polarity: '+' }
    ],
    specs: { startTime: 0, stopTime: 10, dt: 0.25, timeUnits: 'years' }
};

/** How the graders match names: case, spaces and underscores do not matter (SPEC.md, Naming). */
export const nameKey = (name) => String(name ?? '').replace(/\\[nr]/g, ' ').replace(/[\s_]+/g, '_').replace(/^_|_$/g, '').toLowerCase();

/** An equation's text without the spacing that does not change it. */
const equationKey = (equation) => String(equation ?? '').replace(/\s+/g, '').toLowerCase();

/**
 * Parse the command line's optional parameters argument.
 * @param {string|undefined} text The argument
 * @returns {{parameters: Object}|{error: string}}
 */
export function parseParametersArgument(text) {
    if (text === undefined) return { parameters: {} };
    let parsed;
    try {
        parsed = JSON.parse(text);
    } catch (err) {
        return { error: `The second argument must be a JSON object, e.g. '{"assistant":"some-id"}'. It is not JSON: ${err.message}` };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { error: `The second argument must be a JSON object, e.g. '{"assistant":"some-id"}'; got ${text}` };
    }
    return { parameters: parsed };
}

/**
 * Whether a python with PySD can be run, which the simulation check needs.
 * @param {string} python The python command
 * @returns {boolean}
 */
function pysdAvailable(python) {
    const probe = spawnSync(python, ['-c', 'import pysd'], { stdio: 'ignore', timeout: 120_000 });
    return probe.status === 0;
}

/**
 * Run every check against an app.
 *
 * @param {string} url The app's base URL
 * @param {Object} options
 * @param {Object} options.parameters Merged into every session's setup.parameters
 * @param {number} options.turnTimeoutMs How long one turn may take
 * @param {string|null} options.python The python command for the simulation check, or null to skip
 *   it (with a warning)
 * @param {function(string): void} options.log Where each line of the report goes
 * @param {boolean} options.abm Also check the individual-based mode (`abm`) and `/run`
 * @returns {Promise<{problems: Array<string>, warnings: Array<string>}>}
 */
export async function runConformance(url, options) {
    const { parameters, turnTimeoutMs, python, log, abm } = options;
    const base = url.replace(/\/+$/, '');
    const problems = [];
    const warnings = [];
    const note = (ok, message) => {
        log(`${ok ? 'ok  ' : 'FAIL'} ${message}`);
        if (!ok) problems.push(message);
        return ok;
    };
    const warn = (message) => {
        log(`warn ${message}`);
        warnings.push(message);
    };

    const checkSdJson = (model, label) => {
        note(Array.isArray(model.variables), `${label}: model.variables is an array`);
        note(model.relationships === undefined || Array.isArray(model.relationships), `${label}: model.relationships is an array when present`);
        for (const v of model.variables || []) {
            if (typeof v?.name !== 'string' || !v.name) { note(false, `${label}: every variable has a name`); break; }
        }
        for (const r of model.relationships || []) {
            if (typeof r?.from !== 'string' || typeof r?.to !== 'string') { note(false, `${label}: every relationship has string "from" and "to"`); break; }
        }
    };

    const checkOptional = (turn, label) => {
        if (turn.toolCalls !== undefined) {
            note(turn.toolCalls.every((c) => typeof c?.toolName === 'string'), `${label}: every toolCalls entry has a toolName`);
        }
        if (turn.cost === undefined) warn(`${label}: no "cost"; every turn will count as unpriced and the run's cost will be a lower bound`);
        else note(typeof turn.cost?.total === 'number', `${label}: cost.total is a number`);
        if (turn.about === undefined) warn(`${label}: no "about"; results will not record what answered`);
        else note(typeof turn.about === 'object' && turn.about !== null && !Array.isArray(turn.about), `${label}: about is an object`);
    };

    // One session: the turns are sent in order, the session always ended.
    const holdSession = async (title, setup, texts, check) => {
        const session = openSession(base, setup, turnTimeoutMs);
        log(`${title}: session ${session.id}`);
        try {
            for (const [i, text] of texts.entries()) {
                const label = `${title}, turn ${i + 1}`;
                const turn = checkTurn(await session.send(text));
                note(true, `${label}: answered with a reply and an sd-json model${i > 0 ? ' (a message without setup, in the same session)' : ''}`);
                checkSdJson(turn.model, label);
                checkOptional(turn, label);
                await check(turn, i, label);
            }
        } catch (err) {
            note(false, `${title}: the app answered: ${err.message}`);
        } finally {
            await session.end();
        }
        return session.id;
    };

    // The smallest agent-based model: `counters` individuals, each with a `count` starting at 0 and
    // going up by `step` every period; output `total_count`, the sum over individuals.
    const checkAbm = async function() {
        const session = openSession(base, { mode: 'abm', model: null, parameters: { ...parameters }, userPresent: false }, turnTimeoutMs);
        log(`abm: session ${session.id}`);
        try {
            const turn = checkTurn(await session.send([
                'Build a standalone agent-based model, with every individual represented: there are `counters` individuals (base value 5), each with a `count` that starts at 0 and goes up by `step` (base value 1) every period, for 10 periods.',
                'What the model must expose, by exactly these names:',
                '- parameters (with their base values): `counters` (5), `step` (1). Each run may set any of them.',
                '- outputs, reported at times 0, 1, 2, ..., 10: `total_count`, the sum of every individual\'s `count`.',
                '- for each individual alive at the end of a run: an `id` and `count`.',
                '- all randomness must come from the run\'s seed, so the same seed and parameters always give the same run.',
            ].join('\n')));
            const label = 'abm, turn 1';
            note(true, `${label}: answered with a reply and a model`);
            checkOptional(turn, label);
            const iface = turn.interface;
            const names = (list) => new Set((Array.isArray(list) ? list : []).map((x) => (typeof x === 'string' ? x : x?.name)));
            note(Boolean(iface) && names(iface.parameters).has('counters') && names(iface.parameters).has('step') && names(iface.outputs).has('total_count') && names(iface.individualStates).has('count'),
                `${label}: "interface" binds counters, step, total_count and count`);
            const request = { seed: 7, stopTime: 10, reportInterval: 1, parameters: { counters: 4, step: 2 }, individuals: true };
            const first = await session.run(request);
            note(true, 'abm: /run answered in the protocol\'s shape');
            const series = first.outputs.total_count;
            note(Array.isArray(series) && series.length === reportPoints(10, 1), 'abm: /run reports total_count at every report time');
            note(Array.isArray(series) && series[10] === 80, `abm: /run takes the parameters it is given (4 counters stepping by 2 for 10 periods total 80; got ${series?.[10]})`);
            note(Array.isArray(first.individuals) && first.individuals.length === 4 && first.individuals.reduce((a, i) => a + Number(i.count), 0) === series?.[10],
                'abm: /run reports 4 individuals whose counts add up to total_count');
            const again = await session.run(request);
            note(JSON.stringify(again.outputs) === JSON.stringify(first.outputs), 'abm: the same seed and parameters give the same run');
        } catch (err) {
            note(false, `abm: the app answered: ${err.message}`);
        } finally {
            await session.end();
        }
    };

    const find = (model, name) => (model.variables || []).find((v) => nameKey(v?.name) === nameKey(name));

    // 1. A causal loop diagram, then a follow-up without setup.
    const cldSession = await holdSession('cld', {
        mode: 'cld',
        model: null,
        parameters: { problemStatement: 'Checking that an application implements the BEAMS app protocol.', ...parameters },
        userPresent: true
    }, [
        'Draw a causal loop diagram with exactly two variables, "births" and "population": births increase population, and population increases births. Keep it that small.',
        'In one sentence: is that loop reinforcing or balancing?'
    ], (turn, i, label) => {
        if (i === 0) note(turn.model.variables?.length > 0, `${label}: the model is no longer empty (the diagram was written)`);
        else note(turn.reply.trim().length > 0, `${label}: the reply has text`);
    });

    // 2. A stock-and-flow model sent as the starting model, which must come back intact and simulate.
    let returnedSfd = null;
    await holdSession('sfd', {
        mode: 'sfd',
        model: structuredClone(CONFORMANCE_SFD_MODEL),
        parameters: { problemStatement: 'Checking that an application reads and returns a stock-and-flow model intact.', ...parameters },
        userPresent: false
    }, [
        'Do not change the model. In one sentence, name its stock and the flows into and out of it.'
    ], (turn, i, label) => {
        returnedSfd = turn.model;
        const stock = find(turn.model, 'Population');
        const births = find(turn.model, 'births');
        const deaths = find(turn.model, 'deaths');
        const lookup = find(turn.model, 'birth fraction');
        note(stock?.type === 'stock', `${label}: the stock "Population" came back as a stock`);
        note(births?.type === 'flow' && deaths?.type === 'flow', `${label}: "births" and "deaths" came back as flows`);
        note((stock?.inflows || []).some((n) => nameKey(n) === 'births'), `${label}: the stock's inflows name "births"`);
        note((stock?.outflows || []).some((n) => nameKey(n) === 'deaths'), `${label}: the stock's outflows name "deaths"`);
        note(equationKey(stock?.equation) === '100', `${label}: the stock's initial value is still 100`);
        note(births?.uniflow === true, `${label}: "births" still has uniflow: true`);
        const points = Array.isArray(lookup?.graphicalFunction) ? lookup.graphicalFunction : lookup?.graphicalFunction?.points;
        note(Array.isArray(points) && points.length === 3, `${label}: the lookup "birth fraction" kept its 3 points`);
        const specs = turn.model.specs || {};
        const sent = CONFORMANCE_SFD_MODEL.specs;
        note(specs.startTime === sent.startTime && specs.stopTime === sent.stopTime && specs.dt === sent.dt,
            `${label}: specs kept startTime ${sent.startTime}, stopTime ${sent.stopTime}, dt ${sent.dt}`);
    });

    // The graders' path for a returned stock-and-flow model: sd-json -> XMILE -> PySD.
    if (returnedSfd) {
        let xmile = null;
        try {
            xmile = SDJsonToXMILE(structuredClone(returnedSfd), { modelName: 'conformance', vendor: 'BEAMS', product: 'conformance', version: '1.0' });
            note(true, 'sfd: the returned model converts to XMILE');
        } catch (err) {
            note(false, `sfd: the returned model converts to XMILE: ${err.message}`);
        }
        if (xmile && python === null) {
            warn('sfd: simulation skipped (no python given)');
        } else if (xmile && !pysdAvailable(python)) {
            warn(`sfd: simulation skipped: "${python}" with PySD is not available (pip install -r third-party/PySD-simulator/requirements.txt)`);
        } else if (xmile) {
            const stockName = find(returnedSfd, 'Population')?.name ?? 'Population';
            try {
                const run = await new PySDSimulator(xmile, python).simulate([stockName]);
                const series = run[stockName] || [];
                note(series.length > 1 && Math.abs(series[0] - 100) < 1e-6 && series.every(Number.isFinite),
                    `sfd: the returned model simulates (Population starts at 100 and stays finite)`);
            } catch (err) {
                note(false, `sfd: the returned model simulates: ${err.message.split('\n')[0]}`);
            }
        }
    }

    // 3. A discussion turn leaves the model as it was.
    await holdSession('sfd-discuss', {
        mode: 'sfd-discuss',
        model: structuredClone(CONFORMANCE_SFD_MODEL),
        parameters: { problemStatement: 'Checking that a discussion leaves the model unchanged.', ...parameters },
        userPresent: false
    }, [
        'In one sentence: what limits this population\'s growth?'
    ], (turn, i, label) => {
        note(turn.reply.trim().length > 0, `${label}: the reply has text`);
        const sent = CONFORMANCE_SFD_MODEL.variables;
        const back = turn.model.variables || [];
        const same = back.length === sent.length && sent.every((v) => {
            const r = find(turn.model, v.name);
            return r && r.type === v.type && equationKey(r.equation) === equationKey(v.equation);
        });
        note(same, `${label}: the model came back unchanged (same variables, types and equations)`);
    });

    // 3b. Individual-based mode, when asked for: the app builds and runs an agent-based model itself.
    if (abm) await checkAbm();

    // 4. The error shape: a session the app has never seen, with no setup, is not a test to run.
    try {
        const { status, raw } = await postRaw(`${base}/message`, { session: randomUUID(), text: 'This message has no setup.' }, 60_000);
        let body = null;
        try { body = JSON.parse(raw); } catch { /* checked below */ }
        if (note(status !== 200, 'a first message without setup is refused (non-200)')) {
            note(typeof body?.error === 'string' && body.error.length > 0, 'the refusal is JSON with a string "error"');
            if (body?.scope !== undefined) note(body.scope === 'test', 'the refusal\'s "scope", when present, is "test"');
        }
    } catch (err) {
        note(false, `a first message without setup: ${err.message}`);
    }

    // 5. /end must be answered, even for a session that is already over. Checked with a bare request,
    // since the client's end() deliberately ignores failures.
    try {
        const { status } = await postRaw(`${base}/end`, { session: cldSession }, 30_000);
        note(status === 200, '/end answers 200 (even for a session that is already over)');
    } catch (err) {
        note(false, `/end: ${err.message}`);
    }

    return { problems, warnings };
}

const isMain = () => {
    if (!process.argv[1]) return false;
    try {
        return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;
    } catch {
        return false;
    }
};

if (isMain()) {
    const url = process.argv[2];
    if (!url) {
        console.error('Usage: node evals/protocol/conformance.js <app base URL, e.g. http://127.0.0.1:7777> [parameters JSON object] [--abm]');
        process.exit(2);
    }
    try {
        new URL(url);
    } catch {
        console.error(`Not a URL: ${url}. Give the app's base URL, e.g. http://127.0.0.1:7777`);
        process.exit(2);
    }
    const abm = process.argv.includes('--abm');
    const positional = process.argv.slice(2).filter((a) => a !== '--abm');
    const parsed = parseParametersArgument(positional[1]);
    if (parsed.error) {
        console.error(parsed.error);
        process.exit(2);
    }
    const { problems, warnings } = await runConformance(url, {
        parameters: parsed.parameters,
        turnTimeoutMs: 15 * 60 * 1000,
        python: 'python3',
        log: (line) => console.log(line),
        abm
    });
    console.log();
    if (warnings.length) console.log(`${warnings.length} warning(s).`);
    if (problems.length) {
        console.log(`${problems.length} problem(s). See evals/protocol/SPEC.md.`);
        process.exit(1);
    }
    console.log('Conforms.');
}
