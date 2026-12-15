/**
 * Request bodies for the harness's local HTTP services (the analysis service, the cost listener).
 *
 * @module evals/protocol/readBody
 */

/** The largest request body the harness's local services read. A model is large; this is far larger. */
export const MAX_BODY_BYTES = 10 * 1024 * 1024;

/**
 * Read a request's body as text, refusing one over `limit` bytes.
 * @param {import('node:http').IncomingMessage} req
 * @param {number} limit Bytes
 * @returns {Promise<string|null>} The body, or null when it was too large
 */
export function readBody(req, limit) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        let over = false;
        req.on('data', (chunk) => {
            if (over) return;
            size += chunk.length;
            if (size > limit) {
                over = true;
                chunks.length = 0;
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => resolve(over ? null : Buffer.concat(chunks).toString('utf8')));
        req.on('error', reject);
    });
}
