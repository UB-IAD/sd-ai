/**
 * Cost from an AI service that reports each LLM call as it makes it.
 *
 * An application under test often does not make the LLM calls itself: it talks to an AI service
 * that does, and the application never sees a price. sd-ai is such a service. Started with
 * TOKEN_REPORTER_URL set, it POSTs every call it makes to that URL:
 *   {provider, model, cost (USD, or null when unpriced), clientId, tokens, timestamp, ...}
 * This listener is what it posts to. The harness reads the calls that arrived while a turn was in
 * flight and charges them to that turn, so the application has nothing to report.
 *
 * A service reports calls, not tests, so a call can only be told apart by when it arrived. That is
 * exact only while one test runs at a time, which is why a config using this must run from an
 * experiment with `"sequential": true` (run.js refuses otherwise).
 *
 * @module evals/protocol/costListener
 */

import http from 'node:http';
import { readBody, MAX_BODY_BYTES } from './readBody.js';

// A call is posted after it completes, on its own request, so it can land a moment after the turn
// it belongs to has answered. A turn's window stays open this long after the answer.
export const SETTLE_MS = 1500;

/**
 * Start listening on a local port.
 * @param {number} port The port the AI service was told to post to (0 for any free port)
 * @returns {Promise<{url: string, mark: () => number, take: (mark: number) => Promise<Object|null>, stop: () => void}>}
 *   `mark()` notes where a turn starts. `take(mark)` waits SETTLE_MS, then returns what every call
 *   reported since that mark cost, in the protocol's `cost` shape ({total, calls, unpricedCalls,
 *   byModel}), or null when no call arrived.
 */
export function startCostListener(port) {
    const reports = [];
    const server = http.createServer(async (req, res) => {
        if (req.method !== 'POST') {
            res.writeHead(405).end();
            return;
        }
        let body;
        try {
            body = await readBody(req, MAX_BODY_BYTES);
        } catch {
            return;
        }
        if (body === null) {
            res.writeHead(413).end();
            return;
        }
        try {
            const report = JSON.parse(body);
            if (report && typeof report === 'object') reports.push(report);
            res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"success":true}');
        } catch {
            res.writeHead(400).end();
        }
    });

    const mark = () => reports.length;

    const take = async (since) => {
        await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
        const calls = reports.slice(since);
        if (calls.length === 0) return null;
        const cost = { total: 0, calls: 0, unpricedCalls: 0, byModel: {} };
        for (const call of calls) {
            const key = `${call.provider ?? 'unknown'}/${call.model ?? 'unknown'}`;
            const perModel = (cost.byModel[key] ??= { calls: 0, cost: 0, unpricedCalls: 0 });
            cost.calls += 1;
            perModel.calls += 1;
            if (typeof call.cost === 'number') {
                cost.total += call.cost;
                perModel.cost += call.cost;
            } else {
                cost.unpricedCalls += 1;
                perModel.unpricedCalls += 1;
            }
        }
        return cost;
    };

    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
            server.unref();
            resolve({
                url: `http://127.0.0.1:${server.address().port}/`,
                mark,
                take,
                stop: () => server.close(),
            });
        });
    });
}

/**
 * Add one cost (the protocol's shape) to another. Either may be null; null and null is null.
 * @param {Object|null} a
 * @param {Object|null} b
 * @returns {Object|null}
 */
export function addCosts(a, b) {
    if (!a) return b ?? null;
    if (!b) return a;
    const byModel = structuredClone(a.byModel ?? {});
    for (const [key, per] of Object.entries(b.byModel ?? {})) {
        const entry = (byModel[key] ??= { calls: 0, cost: 0, unpricedCalls: 0 });
        entry.calls += per.calls ?? 0;
        entry.cost += per.cost ?? 0;
        entry.unpricedCalls += per.unpricedCalls ?? 0;
    }
    return {
        total: (a.total ?? 0) + (b.total ?? 0),
        calls: (a.calls ?? 1) + (b.calls ?? 1),
        unpricedCalls: (a.unpricedCalls ?? 0) + (b.unpricedCalls ?? 0),
        byModel,
    };
}
