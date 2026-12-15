/**
 * The evals' analysis tools, served to any app.
 *
 * Some tests give the agent analysis tools of the evals' own: a what-if run, a sensitivity sweep,
 * calibration against data the test supplies, a one-lever optimization (evals/utilities/
 * analysisTools.js). The graders give credit for using them by name and arguments. sd-ai's bridge
 * hands them to its agent directly; another application exposes them to its assistant as tools of
 * its own and forwards each call here with its current model. Every app then runs the same tools,
 * on the same simulator, against the same data, and the calibration data never has to be loaded
 * into the application.
 *
 *   POST /  {session, tool, arguments, model}  ->  200 {result}  (result may hold {error})
 *   404 {error} for a session no running test registered, 400 {error} for an unknown tool or a body
 *   that is not JSON, 413 {error} for a body over MAX_BODY_BYTES
 *
 * A session is known only while its test runs (register() / unregister()); calls for any other are
 * refused, so nothing reaches a test's data from outside it.
 *
 * The service records every call it serves, per session. The harness adds them to the test's tool
 * log (mergeServedCalls), so an app does not have to report these calls in `toolCalls` itself; one
 * it does report is not counted twice.
 *
 * @module evals/protocol/analysisService
 */

import http from 'node:http';
import { ANALYSIS_TOOL_DEFINITIONS, runAnalysisTool } from '../utilities/analysisTools.js';
import { baseToolName } from '../utilities/toolLog.js';
import { readBody, MAX_BODY_BYTES } from './readBody.js';

/** The tool definitions an app offers its assistant: name, description and JSON schema. */
export const ANALYSIS_TOOLS = ANALYSIS_TOOL_DEFINITIONS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));

/**
 * Start the service on a free local port.
 * @returns {Promise<{url: string, register: (session: string, calibrationData: Object|null) => void,
 *   unregister: (session: string) => void, takeServed: (session: string) => Array<Object>, stop: () => void}>}
 *   `takeServed(session)` returns the calls served for a session since it was last asked, as tool
 *   log entries ({toolName, arguments, isError}), and forgets them.
 */
export function startAnalysisService() {
    // session -> { calibrationData, served: [tool log entries not yet taken] }
    const sessions = new Map();
    const server = http.createServer(async (req, res) => {
        const answer = (status, body) => {
            res.writeHead(status, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(body));
        };
        if (req.method !== 'POST') return answer(405, { error: 'POST only' });
        let raw;
        try {
            raw = await readBody(req, MAX_BODY_BYTES);
        } catch {
            return;
        }
        if (raw === null) return answer(413, { error: `The body is over ${MAX_BODY_BYTES} bytes` });
        let body;
        try {
            body = JSON.parse(raw);
        } catch {
            return answer(400, { error: 'The body is not JSON' });
        }
        const entry = sessions.get(body?.session);
        if (!entry) return answer(404, { error: `No test is running as session ${body?.session}` });
        if (!ANALYSIS_TOOLS.some((t) => t.name === body.tool)) return answer(400, { error: `No analysis tool ${body.tool}` });
        let result;
        try {
            result = await runAnalysisTool(body.tool, body.arguments || {}, body.model || null, entry.calibrationData);
        } catch (err) {
            result = { error: err?.message ?? String(err) };
        }
        // Recorded only while the test still runs: a call answered after it ended belongs to nothing.
        if (sessions.get(body.session) === entry) {
            entry.served.push({ toolName: body.tool, arguments: body.arguments || {}, isError: Boolean(result && typeof result === 'object' && 'error' in result) });
        }
        answer(200, { result });
    });

    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            server.unref();
            resolve({
                url: `http://127.0.0.1:${server.address().port}/`,
                register: (session, calibrationData) => sessions.set(session, { calibrationData: calibrationData ?? null, served: [] }),
                unregister: (session) => sessions.delete(session),
                takeServed: (session) => {
                    const entry = sessions.get(session);
                    if (!entry) return [];
                    const served = entry.served;
                    entry.served = [];
                    return served;
                },
                stop: () => server.close(),
            });
        });
    });
}

/** JSON with object keys sorted, so two equal argument objects compare equal whatever their key order. */
const canonical = (value) => JSON.stringify(value, (key, v) => (
    v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v
));

/**
 * One turn's tool calls: what the app reported, plus the analysis calls the service served during the
 * turn that the app did not report. A served call is the app's own report of it when the app reported
 * a call to the same tool (prefixes ignored) with the same arguments; failing that, any unmatched call
 * to the same tool, since an app may reshape the arguments it reports. What is left is appended, in
 * the order served.
 * @param {Array<Object>|undefined} reported The turn's `toolCalls`, if any
 * @param {Array<Object>} served What the service served during the turn
 * @returns {Array<Object>|undefined} The turn's calls; undefined only when both are empty and the app
 *   reported none
 */
export function mergeServedCalls(reported, served) {
    if (!served.length) return reported;
    const calls = Array.isArray(reported) ? [...reported] : [];
    const unmatched = new Set(calls.map((_, i) => i));
    const take = (predicate) => {
        for (const i of unmatched) {
            if (predicate(calls[i])) { unmatched.delete(i); return true; }
        }
        return false;
    };
    const missing = served.filter((call) => !take((c) => baseToolName(c?.toolName) === call.toolName && canonical(c?.arguments ?? {}) === canonical(call.arguments)));
    const extra = missing.filter((call) => !take((c) => baseToolName(c?.toolName) === call.toolName));
    return [...calls, ...extra];
}
