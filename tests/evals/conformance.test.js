import { describe, test, expect, beforeAll, afterAll } from '@jest/globals';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { simTest } from './simTest.js';
import { runConformance, parseParametersArgument, CONFORMANCE_SFD_MODEL } from '../../evals/protocol/conformance.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CLD = { variables: [{ name: 'births' }, { name: 'population' }], relationships: [{ from: 'births', to: 'population', polarity: '+' }, { from: 'population', to: 'births', polarity: '+' }] };

/**
 * A fake app. `behaviour` says how it deviates from the spec:
 *   sloppy: takes a first message without setup, loses specs and uniflow, edits the model in a
 *   discussion, reports no cost and no about.
 */
const startFakeApp = async function(behaviour) {
    const sessions = new Map();
    const server = http.createServer((req, res) => {
        let raw = '';
        req.on('data', (c) => { raw += c; });
        req.on('end', () => {
            const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
            const body = JSON.parse(raw);
            if (req.url === '/end') { sessions.delete(body.session); return send(200, {}); }
            if (req.url === '/run') {
                // The smallest agent-based model: counters each counting up by step. 'sloppy' ignores the parameters.
                const p = behaviour === 'sloppy' ? { counters: 5, step: 1 } : { counters: 5, step: 1, ...body.parameters };
                const points = Math.round(body.stopTime / body.reportInterval) + 1;
                const total = Array.from({ length: points }, (_, i) => p.counters * p.step * i * body.reportInterval);
                const individuals = Array.from({ length: p.counters }, (_, id) => ({ id, count: p.step * body.stopTime }));
                return send(200, { outputs: { total_count: total }, ...(body.individuals ? { individuals } : {}) });
            }
            let session = sessions.get(body.session);
            if (!session) {
                if (!body.setup && behaviour !== 'sloppy') return send(400, { error: 'Unknown session and no setup' });
                session = { mode: body.setup?.mode, model: body.setup?.model ?? { variables: [], relationships: [] }, turns: 0 };
                sessions.set(body.session, session);
            }
            session.turns += 1;
            if (session.mode === 'cld' && session.turns === 1) session.model = CLD;
            let model = structuredClone(session.model);
            if (behaviour === 'sloppy') {
                delete model.specs;
                for (const v of model.variables) delete v.uniflow;
                if (session.mode === 'sfd-discuss') model.variables.pop();
            }
            const extras = behaviour === 'sloppy' ? {} : { cost: { total: 0, calls: 0, unpricedCalls: 0, byModel: {} }, about: { app: 'Fake', version: '0', model: 'none' } };
            const abm = session.mode === 'abm' ? { model: { variables: [] }, interface: { parameters: ['counters', 'step'], outputs: ['total_count'], individualStates: ['count'] } } : {};
            send(200, { reply: 'A reinforcing loop.', model, toolCalls: [], ...extras, ...abm });
        });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    return { url: `http://127.0.0.1:${server.address().port}`, stop: () => { server.closeAllConnections(); server.close(); } };
};

const options = (python) => ({ parameters: { assistant: 'x' }, turnTimeoutMs: 5000, python, log: () => {}, abm: false });

describe('the conformance check', () => {
    let good;
    let sloppy;
    beforeAll(async () => { good = await startFakeApp('good'); sloppy = await startFakeApp('sloppy'); });
    afterAll(() => { good.stop(); sloppy.stop(); });

    test('an app that follows the spec conforms; skipping the simulation is only a warning', async () => {
        const { problems, warnings } = await runConformance(good.url, options(null));
        expect(problems).toEqual([]);
        expect(warnings).toEqual(['sfd: simulation skipped (no python given)']);
    });

    test('without python and PySD the simulation is skipped with a warning, not a failure', async () => {
        const { problems, warnings } = await runConformance(good.url, options('no-such-python-for-sdai-tests'));
        expect(problems).toEqual([]);
        expect(warnings.join('\n')).toMatch(/simulation skipped: "no-such-python-for-sdai-tests" with PySD is not available/);
    });

    test('an app that loses parts of the model, edits it in a discussion and takes a message without setup fails', async () => {
        const { problems, warnings } = await runConformance(sloppy.url, options(null));
        expect(problems).toEqual(expect.arrayContaining([
            expect.stringMatching(/"births" still has uniflow: true/),
            expect.stringMatching(/specs kept startTime/),
            expect.stringMatching(/the model came back unchanged/),
            expect.stringMatching(/a first message without setup is refused/)
        ]));
        // A missing cost or about is a warning, not a problem.
        expect(problems.join('\n')).not.toMatch(/cost|about/);
        expect(warnings.join('\n')).toMatch(/no "cost"/);
        expect(warnings.join('\n')).toMatch(/no "about"/);
    });

    test('with --abm, an app that builds and runs the model conforms; one that ignores the run\'s parameters fails', async () => {
        expect((await runConformance(good.url, { ...options(null), abm: true })).problems).toEqual([]);
        const { problems } = await runConformance(sloppy.url, { ...options(null), abm: true });
        expect(problems).toEqual(expect.arrayContaining([expect.stringMatching(/abm: \/run takes the parameters/)]));
    });

    test('an app that is not there fails, rather than throwing', async () => {
        const { problems } = await runConformance('http://127.0.0.1:1', options(null));
        expect(problems.length).toBeGreaterThan(0);
    });

    simTest('the returned stock-and-flow model simulates through the graders\' path', async () => {
        const { problems, warnings } = await runConformance(good.url, options('python3'));
        expect(problems).toEqual([]);
        expect(warnings).toEqual([]);
    }, 120000);
});

describe('the conformance command line', () => {
    test('a parameters argument that is not a JSON object is explained, not thrown', () => {
        expect(parseParametersArgument(undefined)).toEqual({ parameters: {} });
        expect(parseParametersArgument('{"assistant":"a"}')).toEqual({ parameters: { assistant: 'a' } });
        expect(parseParametersArgument('{assistant:a}').error).toMatch(/must be a JSON object.*not JSON/);
        expect(parseParametersArgument('[1]').error).toMatch(/must be a JSON object/);
        const run = spawnSync(process.execPath, ['evals/protocol/conformance.js', 'http://127.0.0.1:1', '{bad'], { cwd: ROOT, encoding: 'utf8' });
        expect(run.status).toBe(2);
        expect(run.stderr).toMatch(/must be a JSON object/);
        expect(run.stderr).not.toMatch(/SyntaxError/);
    });

    test('its starting model is the one the schema test validates', () => {
        expect(CONFORMANCE_SFD_MODEL.variables.map((v) => v.type)).toEqual(['stock', 'flow', 'flow', 'variable', 'variable']);
    });
});
