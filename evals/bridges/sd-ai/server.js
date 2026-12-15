/**
 * sd-ai as a system under test: serves one sd-ai engine over the evals' app protocol
 * (evals/protocol/SPEC.md), the same two endpoints Stella, Vensim or any other application
 * implements.
 *
 *   node evals/bridges/sd-ai/server.js --port 7777 --engine quantitative
 *
 * An experiment normally starts it through an engine config's `launch` command. Plain engines get
 * one `generate` call per message. The test-agent-* engines are agents: each protocol session is
 * one agent session (./agentSession.js), held turn by turn until /end.
 *
 * This folder is the only part of evals/ that imports sd-ai. When the evals become their own
 * project, it stays behind (or ships as the reference implementation of the protocol).
 */

import 'dotenv/config';
import http from 'node:http';
import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';

import { withCostAccounting } from '../../../utilities/costAccounting.js';
import { openAgentSession } from './agentSession.js';

// Keep sd-ai's logger quiet unless asked: the harness reads this process's output only from a log
// file, and the agent's debug stream is large.
process.env.SDAI_TEST_MODE ??= 'true';

const argv = yargs(hideBin(process.argv))
    .option('port', { type: 'number', demandOption: true, description: 'Port to listen on (127.0.0.1)' })
    .option('engine', { type: 'string', demandOption: true, description: 'Engine folder under engines/' })
    .help().argv;

const isAgent = argv.engine.startsWith('test-agent-');
const Engine = isAgent ? null : (await import(`../../../engines/${argv.engine}/engine.js`)).default;

/** Live protocol sessions, by the id the harness chose. */
const sessions = new Map();

/** What the test-agent engines hand graders as the model: sd-json and nothing else. */
const normalizeModel = function(model) {
    const m = model || { variables: [], relationships: [] };
    return {
        relationships: m.relationships || [],
        variables: m.variables || [],
        ...(m.specs && { specs: m.specs }),
        ...(m.modules && { modules: m.modules })
    };
};

/**
 * One turn: open the session on its first message, then let the engine or the agent answer.
 * @returns {Promise<{reply: string, model: Object, toolCalls?: Array<Object>}>}
 */
async function turn(body) {
    let session = sessions.get(body.session);
    if (!session) {
        if (!body.setup) throw new Error(`Unknown session ${body.session} and no setup to open it with`);
        const parameters = body.setup.parameters || {};
        if (isAgent) {
            // In the map before the (slow) open, so /end or a harness that gives up mid-open is seen.
            session = { opening: true, ended: false, agent: null };
            sessions.set(body.session, session);
            session.agent = await openAgentSession(body.setup.model ?? null, parameters, Boolean(body.setup.userPresent));
            session.opening = false;
            if (session.ended) {
                session.agent.close();
                throw new Error('The session was ended while it was being opened');
            }
        } else {
            session = { engine: new Engine(), model: body.setup.model ?? undefined, parameters };
            sessions.set(body.session, session);
        }
    }

    if (session.agent) {
        const result = await session.agent.send(body.text);
        return { reply: result.reply, model: normalizeModel(result.model), toolCalls: result.toolCalls };
    }

    // Each engine call gets its own copies: an engine may write to what it is handed.
    const response = await session.engine.generate(
        body.text,
        session.model === undefined ? undefined : structuredClone(session.model),
        structuredClone(session.parameters)
    );
    if (!response || response.err) throw new EngineError(response?.err ?? 'Engine returned nothing');
    if (response.model) session.model = response.model;
    return {
        reply: response.output?.textContent ?? response.supportingInfo?.explanation ?? '',
        // A discussion engine leaves the model as it was.
        model: session.model ?? { variables: [], relationships: [] },
        ...(Array.isArray(response.toolLog) ? { toolCalls: response.toolLog } : {})
    };
}

/** An engine's own `{err}`: passed on verbatim, so the harness can tell a refusal from an outage. */
class EngineError extends Error {}

const readJson = function(req) {
    return new Promise((resolve, reject) => {
        let raw = '';
        req.setEncoding('utf8');
        req.on('data', (chunk) => { raw += chunk; });
        req.on('end', () => {
            try { resolve(raw ? JSON.parse(raw) : {}); } catch (err) { reject(err); }
        });
        req.on('error', reject);
    });
};

const respond = function(res, status, body) {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
};

const server = http.createServer(async (req, res) => {
    let body;
    try {
        body = await readJson(req);
    } catch {
        return respond(res, 400, { error: 'Request body is not JSON' });
    }
    if (req.method !== 'POST' || typeof body.session !== 'string') {
        return respond(res, 400, { error: 'Expected POST with a "session" string' });
    }

    if (req.url === '/end') {
        const session = sessions.get(body.session);
        if (session?.opening) session.ended = true; // closed as soon as it has opened
        else session?.agent?.close();
        sessions.delete(body.session);
        return respond(res, 200, {});
    }

    if (req.url !== '/message' || typeof body.text !== 'string') {
        return respond(res, 404, { error: 'Unknown endpoint, or /message without a "text" string' });
    }

    // The harness gave up on this turn (its timeout, or the run was stopped): stop the agent rather
    // than let it keep spending on an answer nobody will read.
    res.on('close', () => {
        if (res.writableEnded) return;
        const session = sessions.get(body.session);
        if (session?.opening) session.ended = true;
        else session?.agent?.stop();
    });

    // Every LLM call made while answering lands in this scope, however deep: an engine's own call,
    // an agent's conversation turn and every engine it drives through a tool. A failed turn still
    // reports what it spent, so a retried test is charged for every attempt.
    const { value, accounting } = await withCostAccounting(async () => {
        try {
            return { ok: await turn(body) };
        } catch (err) {
            return { error: err instanceof EngineError ? err.message : err.toString() };
        }
    });
    const cost = {
        total: accounting.totalCost,
        calls: accounting.calls,
        unpricedCalls: accounting.unpricedCalls,
        byModel: accounting.byModel
    };
    if (value.error !== undefined) return respond(res, 500, { error: value.error, cost });
    respond(res, 200, { ...value.ok, cost });
});

// No timeout of our own: an agent turn can legitimately run for many minutes, and the harness
// owns the turn timeout.
server.requestTimeout = 0;
server.headersTimeout = 0;
server.listen(argv.port, '127.0.0.1');
