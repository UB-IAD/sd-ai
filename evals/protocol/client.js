/**
 * The harness's side of the BEAMS app protocol (evals/protocol/SPEC.md): two HTTP endpoints the
 * system under test serves.
 *
 *   POST {url}/message  {session, text, setup?} -> {reply, model, toolCalls?, cost?, about?}
 *   POST {url}/end      {session}
 *
 * The harness picks the session id; the first message of a session carries the setup.
 *
 * @module evals/protocol/client
 */

import { randomUUID } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';

/**
 * An app that could not be reached, or answered with an error rather than a turn. `cost` carries
 * what a failed turn reported spending, when it did. `scope` is 'test' when the app said the error
 * belongs to this one test (`{"error", "scope": "test"}`): the test is scored as failed, without
 * retries, and the run carries on. Otherwise it is null.
 */
export class AppError extends Error {
    constructor(message, cost, scope) {
        super(message);
        this.cost = cost ?? null;
        this.scope = scope === 'test' ? 'test' : null;
    }
}

/**
 * POST a JSON body and return the answer's status and text, whatever the status.
 *
 * Built on node:http rather than the global fetch: fetch (undici) gives up on a response whose
 * headers take longer than 300s, whatever signal it is handed, and an agent turn can take far
 * longer than that. Here `timeoutMs` is the only limit. When it runs out the connection is closed,
 * which tells the app to abandon the turn (see SPEC.md).
 *
 * @param {string} url Full endpoint URL
 * @param {Object} body Request body
 * @param {number} timeoutMs Give up after this long
 * @returns {Promise<{status: number, raw: string}>} The response's status code and body text
 */
export function postRaw(url, body, timeoutMs) {
    return new Promise((resolve, reject) => {
        let target;
        try {
            target = new URL(url);
        } catch {
            reject(new AppError(`Not a URL: ${url}`, null, null));
            return;
        }
        const transport = target.protocol === 'https:' ? https : http;
        const payload = Buffer.from(JSON.stringify(body));
        let settled = false;
        let request = null;
        const finish = (err, value) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (err) reject(err);
            else resolve(value);
        };
        const timer = setTimeout(() => {
            finish(new AppError(`No answer from ${url} within ${Math.round(timeoutMs / 1000)}s`, null, null), null);
            request?.destroy();
        }, timeoutMs);

        // A fresh connection per request (agent: false): a turn can sit idle for an hour, and a
        // kept-alive socket the app has since closed would fail the next turn for no reason.
        request = transport.request(target, {
            method: 'POST',
            agent: false,
            headers: { 'content-type': 'application/json', 'content-length': payload.length }
        }, (response) => {
            const chunks = [];
            response.on('data', (chunk) => chunks.push(chunk));
            response.on('error', (err) => finish(new AppError(`Could not read the answer from ${url}: ${err.code || err.message}`, null, null), null));
            response.on('close', () => {
                if (!response.complete) finish(new AppError(`The answer from ${url} was cut off`, null, null), null);
            });
            response.on('end', () => finish(null, { status: response.statusCode, raw: Buffer.concat(chunks).toString('utf8') }));
        });
        request.on('error', (err) => finish(new AppError(`Could not reach ${url}: ${err.code || err.message}`, null, null), null));
        request.end(payload);
    });
}

/**
 * POST a JSON body and return the parsed JSON answer. A non-2xx answer throws an AppError carrying
 * the app's `error`, `cost` and `scope`.
 * @param {string} url Full endpoint URL
 * @param {Object} body Request body
 * @param {number} timeoutMs Give up after this long
 * @returns {Promise<Object>} The parsed response body
 */
export async function postJson(url, body, timeoutMs) {
    const { status, raw } = await postRaw(url, body, timeoutMs);
    let parsed = null;
    try {
        parsed = raw ? JSON.parse(raw) : {};
    } catch {
        // Not JSON: reported below with whatever text came back.
    }
    if (status < 200 || status > 299) {
        throw new AppError(
            parsed?.error ? String(parsed.error) : `HTTP ${status} from ${url}: ${raw.slice(0, 300)}`,
            parsed?.cost,
            parsed?.scope
        );
    }
    if (parsed === null) throw new AppError(`Response from ${url} is not JSON: ${raw.slice(0, 300)}`, null, null);
    return parsed;
}

/**
 * Check one turn's answer against the protocol, so an app that answers wrongly fails loudly here
 * rather than scoring as an empty model.
 * @param {Object} turn The parsed /message response
 * @returns {Object} The same turn
 */
export function checkTurn(turn) {
    if (typeof turn.reply !== 'string') throw new AppError('Protocol: /message response is missing a string "reply"', null, null);
    if (!turn.model || typeof turn.model !== 'object' || Array.isArray(turn.model)) {
        throw new AppError('Protocol: /message response is missing an sd-json "model" object', null, null);
    }
    if (turn.toolCalls !== undefined && !Array.isArray(turn.toolCalls)) {
        throw new AppError('Protocol: "toolCalls" must be an array when present', null, null);
    }
    return turn;
}

/**
 * Open a session with an app.
 *
 * @param {string} baseUrl The app's base URL, e.g. http://127.0.0.1:7777
 * @param {Object} setup What the first message carries: {mode, model, parameters, userPresent}
 * @param {number} turnTimeoutMs How long one turn may take
 * @returns {{id: string, send: function(string): Promise<Object>, end: function(): Promise<void>}}
 */
export function openSession(baseUrl, setup, turnTimeoutMs) {
    const base = baseUrl.replace(/\/+$/, '');
    const id = randomUUID();
    let first = true;

    return {
        id,
        async send(text) {
            const body = { session: id, text, ...(first ? { setup } : {}) };
            first = false;
            return checkTurn(await postJson(`${base}/message`, body, turnTimeoutMs));
        },
        // Best effort: a session the app has already lost is not worth failing a test over.
        async end() {
            try {
                await postJson(`${base}/end`, { session: id }, 30_000);
            } catch {
                // ignored
            }
        }
    };
}
