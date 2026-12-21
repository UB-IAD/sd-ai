/**
 * The conversation a test holds with the system under test, turn by turn.
 *
 * Every system under test, whether an sd-ai engine or agent behind the bridge or another
 * vendor's application, is talked to through one function, `send(text)`, which delivers one user
 * message and resolves with the app's turn: its reply, its model and, optionally, the tool calls it
 * made. Everything about how a test unfolds lives here, so every system is
 * held to exactly the same conversation:
 *
 * - the test's prompt is the first message
 * - fixed follow-up `turns` are sent in order
 * - a `userScript` answers whatever the agent asked about from its fact bank, and nothing else
 *   (evals/utilities/scriptedUser.js), then sends its closing message
 * - a run that should build a model and ends with an empty one gets a single correction, the way a
 *   real user would point it out, rather than banking a zero that measures nothing about modeling
 *
 * It returns what the graders read: the final model, all of the agent's text, the tool log and, for
 * conversations, the transcript and the model as it stood after every agent turn.
 *
 * @module evals/conversation
 */

import { answerFromScript } from './utilities/scriptedUser.js';

/**
 * Sent as an extra turn when a model-building run ends without the agent ever writing a model.
 * Answering in prose scores as an empty model, which measures nothing about the modeling. A real
 * user would say exactly this and the agent would recover, so the harness says it once too.
 */
export const MODEL_NOT_WRITTEN_CORRECTION = `Your answer never reached the model. The diagram is still empty — no variables, no relationships.

Prose describing the model is not the model. Write it now: call get_current_model, edit the session model file so it contains every variable and relationship you just described, then call update_model to push it. Do not restate the explanation; produce the model.`;

/**
 * Whether a model carries nothing at all: what an agent that answered in prose and never wrote a
 * model leaves behind.
 * @param {Object} model An sd-json model
 * @returns {boolean} True when the model holds no variables and no relationships
 */
export function modelIsEmpty(model) {
    return (model?.variables || []).length === 0 && (model?.relationships || []).length === 0;
}

/**
 * Whether a test is a conversation: fixed follow-up messages, or a scripted user. The system under
 * test is told a user is present in that case (setup.userPresent), because an agent told nobody can
 * answer will never ask the questions such a test measures.
 * @param {Array<string>|undefined} turns Fixed follow-up messages
 * @param {Object|undefined} userScript A scripted user
 * @returns {boolean}
 */
export function isConversation(turns, userScript) {
    return (Array.isArray(turns) && turns.length > 0) || Boolean(userScript);
}

/**
 * Reject a scripted user that could never answer, before any turn is paid for.
 * @param {Object|undefined} userScript A scripted user
 */
export function validateUserScript(userScript) {
    if (!userScript) return;
    for (const field of ['maxQuestionTurns', 'maxFactsPerTurn']) {
        if (!Number.isInteger(userScript[field]) || userScript[field] < 1) {
            throw new Error(`userScript.${field} must be a positive integer; got ${userScript[field]}`);
        }
    }
}

/**
 * Hold a test's conversation with the system under test.
 *
 * @param {function(string): Promise<{reply: string, model: Object, toolCalls?: Array<Object>, cost?: Object, about?: Object}>} send
 *   Delivers one user message and resolves with the app's turn. Throws when the turn failed.
 * @param {Object} options
 * @param {string} options.prompt The test's prompt: the first message
 * @param {Array<string>|undefined} options.turns Fixed follow-up messages
 * @param {Object|undefined} options.userScript A scripted user (see evals/utilities/scriptedUser.js)
 * @param {boolean} options.correctEmptyModel Send MODEL_NOT_WRITTEN_CORRECTION once if the run ends
 *   with an empty model
 * @returns {Promise<{model: Object, explanation: string, toolLog: Array<Object>|undefined,
 *   transcript: Array<Object>|undefined, snapshots: Array<Object>|undefined, about: Object|undefined,
 *   files: Array<Object>|undefined, interface: Object|undefined}>}
 *   `toolLog` is undefined when the app never reported tool calls; `transcript` and `snapshots`
 *   only exist for conversations.
 */
export async function runConversation(send, options) {
    const { prompt, turns, userScript, correctEmptyModel } = options;
    validateUserScript(userScript);
    const conversation = isConversation(turns, userScript);

    let turnNumber = 0;
    let lastModel = null;
    let toolLog;
    let about;
    // Individual-based modes: the model's own files and the names it binds, as the last turn that
    // reported them left them.
    let files;
    let modelInterface;
    const replies = [];
    const transcript = [];
    const snapshots = [];

    const converse = async function(message, synthetic) {
        transcript.push({ role: 'user', turn: turnNumber + 1, text: message, ...(synthetic ? { synthetic } : {}) });
        const result = await send(message);
        turnNumber++;
        const reply = result?.reply || '';
        lastModel = result?.model || { variables: [], relationships: [] };
        if (Array.isArray(result?.toolCalls)) {
            toolLog = toolLog || [];
            for (const call of result.toolCalls) toolLog.push({ ...call, turn: turnNumber });
        }
        if (result?.about) about = result.about;
        if (Array.isArray(result?.files)) files = result.files;
        if (result?.interface) modelInterface = result.interface;
        replies.push(reply);
        transcript.push({ role: 'agent', turn: turnNumber, text: reply });
        snapshots.push({ turn: turnNumber, model: structuredClone(lastModel) });
        return reply;
    };

    let reply = await converse(prompt, null);

    if (Array.isArray(turns)) {
        for (const turn of turns) reply = await converse(turn, null);
    }

    // The scripted user: after each agent turn it answers whatever the agent asked about from its
    // fact bank, and nothing else. The router decides which facts were asked for; the replies are
    // fixed sentences, so the same question always gets the same answer.
    if (userScript) {
        const released = new Set();
        for (let i = 0; i < userScript.maxQuestionTurns; i++) {
            const answer = await answerFromScript(userScript, reply, released);
            if (answer.done) break;
            answer.factIds.forEach((id) => released.add(id));
            transcript[transcript.length - 1].factsReleasedAfter = answer.factIds;
            reply = await converse(answer.text, null);
        }
        if (userScript.closingMessage) reply = await converse(userScript.closingMessage, null);
    }

    // A build run that produced no model has not been measured, it has been forfeited. Say so once
    // and let the agent write what it already worked out; a second forfeit is a real result.
    if (correctEmptyModel && modelIsEmpty(lastModel)) {
        // Tagged, so a grader counting the user's turns does not count the harness's own nudge.
        await converse(MODEL_NOT_WRITTEN_CORRECTION, 'modelNotWritten');
    }

    return {
        model: lastModel,
        explanation: replies.filter(Boolean).join('\n\n'),
        toolLog,
        transcript: conversation ? transcript : undefined,
        snapshots: conversation ? snapshots : undefined,
        about,
        files,
        interface: modelInterface
    };
}

/**
 * The response every grader reads, built from a finished conversation. Model-building graders read
 * `model`; text graders read `supportingInfo.explanation` or `output.textContent`, which carry the
 * same text; process graders read `toolLog`; conversation graders read `transcript`.
 * @param {Object} result What runConversation returned
 * @returns {Object} The generated response a category's `evaluate` receives
 */
export function toGeneratedResponse(result) {
    const model = result.model || { variables: [], relationships: [] };
    return {
        model,
        supportingInfo: { explanation: result.explanation },
        output: { textContent: result.explanation },
        ...(result.toolLog ? { toolLog: result.toolLog } : {}),
        ...(result.transcript ? { transcript: result.transcript, snapshots: result.snapshots } : {}),
        ...(result.about ? { about: result.about } : {}),
        ...(result.files ? { files: result.files } : {}),
        ...(result.interface ? { interface: result.interface } : {})
    };
}
