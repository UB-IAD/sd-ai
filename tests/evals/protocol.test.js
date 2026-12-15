import { describe, test, expect, jest, beforeAll, afterAll, beforeEach } from '@jest/globals';
import http from 'node:http';

// The scripted user's router: a reply mentioning "delay" asks topic 1; anything with "?" is a question.
jest.unstable_mockModule('../../evals/utilities/judge.js', () => ({
    extract: async (key, messages) => {
        const text = messages[1].content.split('Message:')[1];
        return { asksQuestion: text.includes('?') ? 'yes' : 'no', topics: [{ number: 1, asked: text.includes('delay') ? 'yes' : 'no' }] };
    },
    clearJudgeCache: () => {}
}));

let openSession, runConversation, toGeneratedResponse, MODEL_NOT_WRITTEN_CORRECTION;
beforeAll(async () => {
    ({ openSession } = await import('../../evals/protocol/client.js'));
    ({ runConversation, toGeneratedResponse, MODEL_NOT_WRITTEN_CORRECTION } = await import('../../evals/conversation.js'));
});

// A fake app: answers each message with the next scripted turn, and records what it was sent.
const MODEL = { variables: [{ name: 'a', type: 'variable', equation: '1' }], relationships: [] };
const EMPTY = { variables: [], relationships: [] };
let script = [];
let requests = [];
let server;
let url;

beforeAll(async () => {
    server = http.createServer((req, res) => {
        let raw = '';
        req.on('data', (c) => { raw += c; });
        req.on('end', () => {
            const body = JSON.parse(raw);
            requests.push({ path: req.url, body });
            if (req.url === '/end') { res.writeHead(200); return res.end('{}'); }
            const next = script.shift() ?? { reply: '', model: EMPTY };
            if (next.hang) return; // never answers
            if (next.delayMs) {
                const { delayMs, ...turn } = next;
                setTimeout(() => {
                    res.writeHead(200, { 'content-type': 'application/json' });
                    res.end(JSON.stringify(turn));
                }, delayMs);
                return;
            }
            if (next.status) { res.writeHead(next.status, { 'content-type': 'application/json' }); return res.end(JSON.stringify(next.body)); }
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify(next));
        });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => { server.closeAllConnections(); server.close(); });
beforeEach(() => { script = []; requests = []; });

const SETUP = { mode: 'sfd', model: null, parameters: { problemStatement: 'p' }, userPresent: false };

describe('the protocol client', () => {
    test('the first message of a session carries the setup; later ones do not', async () => {
        script = [{ reply: 'one', model: MODEL }, { reply: 'two', model: MODEL }];
        const session = openSession(url, SETUP, 5000);
        await session.send('first');
        await session.send('second');
        await session.end();
        const messages = requests.filter((r) => r.path === '/message').map((r) => r.body);
        expect(messages[0]).toEqual({ session: session.id, text: 'first', setup: SETUP });
        expect(messages[1]).toEqual({ session: session.id, text: 'second' });
        expect(requests.at(-1)).toEqual({ path: '/end', body: { session: session.id } });
    });

    test('an app error comes back as the error text, with the cost it reported', async () => {
        script = [{ status: 500, body: { error: 'SDCodeError: bad component', cost: { total: 0.5 } } }];
        const session = openSession(url, SETUP, 5000);
        await expect(session.send('x')).rejects.toMatchObject({ message: 'SDCodeError: bad component', cost: { total: 0.5 } });
    });

    test('a turn that breaks the protocol fails loudly rather than scoring as an empty model', async () => {
        script = [{ reply: 'no model here' }];
        await expect(openSession(url, SETUP, 5000).send('x')).rejects.toThrow(/sd-json "model"/);
    });

    test('an app error with "scope": "test" says so; one without scope does not', async () => {
        script = [
            { status: 422, body: { error: 'The model could not be read', scope: 'test' } },
            { status: 503, body: { error: 'overloaded' } },
            { status: 500, body: { error: 'odd', scope: 'everything' } }
        ];
        await expect(openSession(url, SETUP, 5000).send('x')).rejects.toMatchObject({ message: 'The model could not be read', scope: 'test' });
        await expect(openSession(url, SETUP, 5000).send('x')).rejects.toMatchObject({ message: 'overloaded', scope: null });
        await expect(openSession(url, SETUP, 5000).send('x')).rejects.toMatchObject({ scope: null });
    });

    test('a turn is limited only by the turn timeout: slower fails, faster answers', async () => {
        script = [{ delayMs: 600, reply: 'late', model: MODEL }];
        await expect(openSession(url, SETUP, 200).send('x')).rejects.toThrow(/No answer .* within/);
        script = [{ delayMs: 600, reply: 'in time', model: MODEL }];
        expect((await openSession(url, SETUP, 3000).send('x')).reply).toBe('in time');
    });

    test('the client does not go through the global fetch, whose 300s headers timeout would cut long turns', async () => {
        const realFetch = globalThis.fetch;
        globalThis.fetch = () => { throw new Error('fetch must not be used'); };
        try {
            script = [{ reply: 'ok', model: MODEL }];
            expect((await openSession(url, SETUP, 5000).send('x')).reply).toBe('ok');
        } finally {
            globalThis.fetch = realFetch;
        }
    });

    test('a hung app times out, and the connection is closed so the app can abandon the turn', async () => {
        let closed = false;
        const hung = http.createServer((req) => { req.on('close', () => { closed = true; }); });
        await new Promise((r) => hung.listen(0, '127.0.0.1', r));
        try {
            await expect(openSession(`http://127.0.0.1:${hung.address().port}`, SETUP, 200).send('x')).rejects.toThrow(/No answer/);
            for (let i = 0; i < 50 && !closed; i++) await new Promise((r) => setTimeout(r, 10));
            expect(closed).toBe(true);
        } finally {
            hung.closeAllConnections();
            hung.close();
        }
    });

    test('a hung app times out', async () => {
        script = [{ hang: true }];
        await expect(openSession(url, SETUP, 300).send('x')).rejects.toThrow(/No answer/);
    });

    test('an app that is not there says so', async () => {
        await expect(openSession('http://127.0.0.1:1', SETUP, 2000).send('x')).rejects.toThrow(/Could not reach/);
    });
});

describe('the conversation over the protocol', () => {
    const converse = async (options) => {
        const session = openSession(url, SETUP, 5000);
        try {
            return await runConversation(session.send, options);
        } finally {
            await session.end();
        }
    };

    test('a single-shot test is one message; the response carries text, model and no transcript', async () => {
        script = [{ reply: 'built it', model: MODEL }];
        const result = await converse({ prompt: 'build', turns: undefined, userScript: undefined, correctEmptyModel: false });
        const response = toGeneratedResponse(result);
        expect(response.model).toEqual(MODEL);
        expect(response.supportingInfo.explanation).toBe('built it');
        expect(response.output.textContent).toBe('built it');
        expect(response.transcript).toBeUndefined();
        expect(response.toolLog).toBeUndefined();
    });

    test('fixed turns go in order; tool calls are stamped with their turn; text joins every reply', async () => {
        script = [
            { reply: 'first', model: MODEL, toolCalls: [{ toolName: 'update_model', arguments: {}, isError: false }] },
            { reply: 'second', model: MODEL, toolCalls: [{ toolName: 'run_model', arguments: {}, isError: false }] }
        ];
        const result = await converse({ prompt: 'opening', turns: ['follow up'], userScript: undefined, correctEmptyModel: false });
        expect(result.transcript.map((t) => [t.role, t.turn, t.text])).toEqual([
            ['user', 1, 'opening'], ['agent', 1, 'first'], ['user', 2, 'follow up'], ['agent', 2, 'second']
        ]);
        expect(result.toolLog.map((e) => [e.toolName, e.turn])).toEqual([['update_model', 1], ['run_model', 2]]);
        expect(result.explanation).toBe('first\n\nsecond');
        expect(result.snapshots.map((s) => s.turn)).toEqual([1, 2]);
    });

    test('the scripted user answers over the protocol, and its fact bank is never sent to the app', async () => {
        script = [{ reply: 'What is the delay?', model: MODEL }, { reply: 'Thanks.', model: MODEL }, { reply: 'summary', model: MODEL }];
        const userScript = { id: 's', facts: [{ id: 'd', topic: 'the delay', text: 'Nine months.' }], unknownReply: 'Not sure.', maxQuestionTurns: 3, maxFactsPerTurn: 1, closingMessage: 'Now summarize.' };
        const result = await converse({ prompt: 'opening', turns: undefined, userScript, correctEmptyModel: false });
        expect(requests.filter((r) => r.path === '/message').map((r) => r.body.text)).toEqual(['opening', 'Nine months.', 'Now summarize.']);
        expect(JSON.stringify(requests)).not.toContain('the delay');
        expect(result.transcript.find((t) => t.role === 'agent' && t.turn === 1).factsReleasedAfter).toEqual(['d']);
    });

    test('a build that ends empty gets exactly one tagged correction', async () => {
        script = [{ reply: 'prose only', model: EMPTY }, { reply: 'still prose', model: EMPTY }];
        const result = await converse({ prompt: 'build', turns: ['more'], userScript: undefined, correctEmptyModel: true });
        expect(requests.filter((r) => r.path === '/message').at(-1).body.text).toBe(MODEL_NOT_WRITTEN_CORRECTION);
        expect(result.transcript.filter((t) => t.synthetic)).toEqual([expect.objectContaining({ role: 'user', synthetic: 'modelNotWritten' })]);
    });

    test('an app that reports what it is has that recorded on the response', async () => {
        script = [{ reply: 'ok', model: MODEL, about: { app: 'Fake', version: '1' } }];
        const result = await converse({ prompt: 'x', turns: undefined, userScript: undefined, correctEmptyModel: false });
        expect(toGeneratedResponse(result).about).toEqual({ app: 'Fake', version: '1' });
    });
});

describe('launching an app', () => {
    test('a launch command gets a free port, is waited for, and is stopped', async () => {
        const { startApp } = await import('../../evals/protocol/launch.js');
        const os = await import('node:os');
        const path = await import('node:path');
        const prefix = path.join(os.tmpdir(), `sdai-launch-test-${process.pid}`);
        const launch = `node -e "require('http').createServer((q,s)=>s.end('{}')).listen({port},'127.0.0.1')"`;
        const { url: appUrl, stop } = await startApp('fake', { launch }, prefix);
        expect(appUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
        const res = await fetch(`${appUrl}/end`, { method: 'POST', body: '{}' });
        expect(res.status).toBe(200);
        stop();
        (await import('node:fs')).rmSync(`${prefix}_fake_app.log`, { force: true });
    });

    test('a launched app that exits says so; one the harness did not launch never does', async () => {
        const { startApp } = await import('../../evals/protocol/launch.js');
        const os = await import('node:os');
        const path = await import('node:path');
        const prefix = path.join(os.tmpdir(), `sdai-exit-test-${process.pid}`);
        const launch = `node -e "require('http').createServer((q,s)=>s.end('{}')).listen({port},'127.0.0.1'); setTimeout(()=>process.exit(1), 300)"`;
        const app = await startApp('dies', { launch }, prefix);
        expect(app.exited()).toBe(false);
        for (let i = 0; i < 100 && !app.exited(); i++) await new Promise((r) => setTimeout(r, 20));
        expect(app.exited()).toBe(true);
        (await import('node:fs')).rmSync(`${prefix}_dies_app.log`, { force: true });
        expect((await startApp('given', { url: 'http://127.0.0.1:1' }, prefix)).exited()).toBe(false);
    });

    test('an app that exits after it was ready is not said to have exited before it was ready', async () => {
        const { startApp } = await import('../../evals/protocol/launch.js');
        const os = await import('node:os');
        const path = await import('node:path');
        const prefix = path.join(os.tmpdir(), `sdai-late-exit-test-${process.pid}`);
        const launch = `node -e "require('http').createServer((q,s)=>s.end('{}')).listen({port},'127.0.0.1'); setTimeout(()=>process.exit(3), 300)"`;
        const app = await startApp('late', { launch }, prefix);
        for (let i = 0; i < 100 && !app.exitReason(); i++) await new Promise((r) => setTimeout(r, 20));
        expect(app.exitReason()).toMatch(/app exited \(3\)/);
        expect(app.exitReason()).not.toMatch(/before it was ready/);
        (await import('node:fs')).rmSync(`${prefix}_late_app.log`, { force: true });
    });

    test('an app that exits before it is ready says so', async () => {
        const { startApp } = await import('../../evals/protocol/launch.js');
        const os = await import('node:os');
        const path = await import('node:path');
        const prefix = path.join(os.tmpdir(), `sdai-early-exit-test-${process.pid}`);
        await expect(startApp('early', { launch: 'node -e "process.exit(4)"', launchTimeoutMs: 10000 }, prefix)).rejects.toThrow(/exited \(4\) before it was ready/);
        (await import('node:fs')).rmSync(`${prefix}_early_app.log`, { force: true });
    });

    test('one crash seen by many tests at once is one restart', async () => {
        const { relaunchIfExited } = await import('../../evals/protocol/launch.js');
        let alive = false;
        const launched = { app: { exited: () => !alive }, restarts: 0, relaunching: null };
        let starts = 0;
        const restart = async () => {
            starts += 1;
            await new Promise((r) => setTimeout(r, 50));
            alive = true;
            launched.app = { exited: () => !alive };
        };
        const results = await Promise.all(Array.from({ length: 8 }, () => relaunchIfExited(launched, 5, restart)));
        expect(starts).toBe(1);
        expect(launched.restarts).toBe(1);
        expect(results.filter(Boolean)).toHaveLength(1);
        // A later request finds the new app running.
        expect(await relaunchIfExited(launched, 5, restart)).toBe(false);
        // A second crash is a second restart; the limit holds.
        alive = false;
        await relaunchIfExited(launched, 2, restart);
        alive = false;
        expect(await relaunchIfExited(launched, 2, restart)).toBe(false);
        expect(launched.restarts).toBe(2);
        // An app the harness did not launch is never restarted.
        expect(await relaunchIfExited(undefined, 5, restart)).toBe(false);
    });

    test('a config with neither url nor launch is rejected', async () => {
        const { startApp } = await import('../../evals/protocol/launch.js');
        await expect(startApp('none', {}, 'x')).rejects.toThrow(/neither "url" nor "launch"/);
    });
});

describe('the sd-ai bridge', () => {
    test('serves an sd-ai engine over the protocol, with its cost, and ends cleanly', async () => {
        const { startApp } = await import('../../evals/protocol/launch.js');
        const os = await import('node:os');
        const path = await import('node:path');
        const prefix = path.join(os.tmpdir(), `sdai-bridge-test-${process.pid}`);
        const { url: appUrl, stop } = await startApp('predprey', { launch: 'node evals/bridges/sd-ai/server.js --port {port} --engine predprey' }, prefix);
        try {
            const session = openSession(appUrl, { mode: 'cld', model: null, parameters: {}, userPresent: false }, 30000);
            const turn = await session.send('anything');
            expect(turn.model.variables.map((v) => v.name).sort()).toEqual(['predator', 'prey']);
            expect(turn.cost).toEqual({ total: 0, calls: 0, unpricedCalls: 0, byModel: {} });
            expect(turn.toolCalls).toBeUndefined();
            await session.end();
            // An unknown session without setup is refused, with the reason.
            await expect(openSession(appUrl, null, 30000).send('x')).rejects.toThrow(/no setup/);
        } finally {
            stop();
            (await import('node:fs')).rmSync(`${prefix}_predprey_app.log`, { force: true });
        }
    }, 60000);
});
