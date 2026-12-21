import { describe, test, expect, beforeAll, afterAll } from '@jest/globals';
import http from 'node:http';
import { gradeRuns } from '../../../evals/utilities/individualModels/grade.js';
import { candidatePlan, CANDIDATE_SEEDS } from '../../../evals/utilities/individualModels/scenario.js';
import { executeRunPlan } from '../../../evals/utilities/individualModels/runPlan.js';
import { openSession, checkRun, reportPoints } from '../../../evals/protocol/client.js';
import { referenceDistributions } from '../../../evals/utilities/individualModels/grade.js';

// A toy scenario: `count` individuals, each `lit` with probability `p` (drawn once); output `lit_count`.
const SCENARIO = {
    id: 'toy', split: 'dev', mechanic: 'toy',
    names: { parameters: { count: 'n', p: 'chance' }, outputs: { lit: 'lit_count' }, states: { lit: 'is_lit' }, values: {} },
    stopTime: 2, reportInterval: 1,
    settings: { base: { count: 100, p: 0.3 }, more: { count: 100, p: 0.6 } },
    individualsSetting: 'base', varianceSetting: 'base',
    checks: [{ output: 'lit', statistic: 'final', abs: 1 }],
    individualChecks: [{ output: 'lit', rule: 'countWhere', state: 'lit', value: 1 }],
};

// A deterministic stand-in for a random number generator, so the tests need no Python.
const rng = (seed) => {
    let s = seed * 2654435761 % 4294967296;
    return () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; };
};
const toyRun = (request, options) => {
    const draw = rng(options.fixedSeed ?? request.seed);
    const p = options.ignoreParameters ? 0.3 : request.parameters.chance;
    const lit = Array.from({ length: request.parameters.n }, () => (draw() < p ? 1 : 0));
    const total = lit.reduce((a, b) => a + b, 0) + (options.offBy ?? 0);
    const out = { outputs: { lit_count: Array.from({ length: reportPoints(request.stopTime, request.reportInterval) }, () => total) } };
    if (request.individuals && !options.noIndividuals) out.individuals = lit.map((v, i) => ({ id: i, is_lit: v }));
    return out;
};
const responseFrom = (options) => ({
    interface: options.interface ?? { parameters: ['n', 'chance'], outputs: ['lit_count'], individualStates: ['is_lit'] },
    runs: candidatePlan(SCENARIO).map((p) => {
        const answer = toyRun(p, p.key === 'repeat' && options.unstable ? { ...options, fixedSeed: 999 } : options);
        return { ...p, ...answer };
    }),
});
// The reference: the same toy, over seeds of its own.
const REFERENCE = referenceDistributions(SCENARIO, Object.fromEntries(Object.keys(SCENARIO.settings).map((s) => [s,
    Array.from({ length: 100 }, (_, i) => toyRun({ seed: 5000 + i, stopTime: 2, reportInterval: 1, parameters: { n: 100, chance: SCENARIO.settings[s].p }, individuals: false }, {}))
])));
const EXPECTATIONS = { scenario: SCENARIO, reference: REFERENCE };
const types = (response) => gradeRuns(response, EXPECTATIONS).map((f) => f.type);

describe('individual-based grading', () => {
    test('a model that behaves like the reference passes', () => {
        expect(types(responseFrom({}))).toEqual([]);
    });
    test('a missing interface name fails', () => {
        expect(types(responseFrom({ interface: { parameters: ['n'], outputs: ['lit_count'], individualStates: ['is_lit'] } }))).toEqual(['Interface incomplete']);
    });
    test('a seed that does not reproduce its run fails', () => {
        expect(types(responseFrom({ unstable: true }))).toEqual(['Not reproducible']);
    });
    test('a model that ignores its parameters fails', () => {
        expect(types(responseFrom({ ignoreParameters: true }))).toEqual(['Parameter ignored', 'Behavior differs']);
    });
    test('a model whose seeds all give the same run fails', () => {
        expect(types(responseFrom({ fixedSeed: 7 }))).toContain('No variation');
    });
    test('aggregates that the individuals do not add up to fail', () => {
        expect(types(responseFrom({ offBy: 3 }))).toEqual(['Individuals inconsistent']);
        expect(types(responseFrom({ noIndividuals: true }))).toEqual(['Individuals inconsistent']);
    });
    test('a run that failed ends the grading', () => {
        const response = responseFrom({});
        response.runs[3] = { ...response.runs[3], outputs: undefined, error: 'the model crashed' };
        expect(types(response)).toEqual(['Run failed']);
        expect(types({ interface: response.interface })).toEqual(['Run failed']);
    });
    test('a missing output fails', () => {
        const response = responseFrom({});
        response.runs[0] = { ...response.runs[0], outputs: {} };
        expect(types(response)).toEqual(['Output missing']);
    });
});

describe('the run request', () => {
    let server, url, calls, failAt;
    beforeAll(async () => {
        server = http.createServer((req, res) => {
            let raw = '';
            req.on('data', (c) => { raw += c; });
            req.on('end', () => {
                const body = JSON.parse(raw);
                calls.push({ path: req.url, body });
                if (req.url === '/run') {
                    if (failAt !== null && calls.filter((c) => c.path === '/run').length === failAt) {
                        res.writeHead(500, { 'content-type': 'application/json' });
                        return res.end(JSON.stringify({ error: 'the model does not run', scope: 'test' }));
                    }
                    res.writeHead(200, { 'content-type': 'application/json' });
                    return res.end(JSON.stringify(toyRun(body, {})));
                }
                res.writeHead(200, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ reply: 'built', model: { variables: [] }, interface: { parameters: ['n', 'chance'], outputs: ['lit_count'], individualStates: ['is_lit'] }, files: [{ path: 'models/toy.txt', content: 'x' }] }));
            });
        });
        await new Promise((r) => server.listen(0, '127.0.0.1', r));
        url = `http://127.0.0.1:${server.address().port}`;
    });
    afterAll(() => { server.closeAllConnections(); server.close(); });

    test('the harness asks for every planned run and the answers grade like the model', async () => {
        calls = []; failAt = null;
        const session = openSession(url, { mode: 'abm', model: null, parameters: {}, userPresent: false }, 10000);
        const turn = await session.send('build it');
        expect(turn.interface.outputs).toEqual(['lit_count']);
        const runs = await executeRunPlan(session, candidatePlan(SCENARIO));
        const runCalls = calls.filter((c) => c.path === '/run');
        expect(runCalls.length).toBe(2 * CANDIDATE_SEEDS + 1);
        expect(runCalls[0].body).toMatchObject({ session: session.id, seed: 1, stopTime: 2, reportInterval: 1, parameters: { n: 100, chance: 0.3 }, individuals: true });
        expect(runCalls[0].body.key).toBeUndefined();
        expect(gradeRuns({ interface: turn.interface, runs }, EXPECTATIONS)).toEqual([]);
    });

    test('a run the app cannot do is recorded, and the rest are recorded as not run', async () => {
        calls = []; failAt = 3;
        const session = openSession(url, { mode: 'abm', model: null, parameters: {}, userPresent: false }, 10000);
        const runs = await executeRunPlan(session, candidatePlan(SCENARIO));
        expect(calls.filter((c) => c.path === '/run').length).toBe(3);
        expect(runs.length).toBe(2 * CANDIDATE_SEEDS + 1);
        expect(runs[2].error).toBe('the model does not run');
        expect(runs[3].error).toMatch(/not run/);
    });

    test('an answer in the wrong shape belongs to the test', () => {
        expect(() => checkRun({ outputs: { a: [1, 2] } }, 3)).toThrow(/3 finite numbers/);
        expect(() => checkRun({}, 3)).toThrow(/outputs/);
        expect(() => checkRun({ outputs: { a: [1, 2, 3] }, individuals: [{ x: 1 }] }, 3)).toThrow(/id/);
        try { checkRun({}, 3); } catch (e) { expect(e.scope).toBe('test'); }
    });
});
