import express from 'express'
import { currentManifest } from '../../acp/manifestStore.js'
import { ARCHIVE_ORIGIN_HOST, archiveHostFor, repackagedFile, repackaging } from '../../acp/repackage.js'

// GET /api/v1/acp/manifest -- the ACP manifest for client applications (see acp/buildManifest.js).
// ?protocol= is the manifest protocol the client speaks (absent: 1); the answer is in that protocol
// while it is supported, and X-ACP-Protocol says which. ?client= and ?clientVersion= identify the
// client; cut-offs are decided by the client from the envelope, so they are informational here.
const router = express.Router()

router.get('/manifest', (req, res) => {
    const manifest = currentManifest(req.query.protocol);
    if (!manifest) {
        // Not built yet. The client falls back to its cache.
        res.set('Retry-After', '60');
        return res.status(503).send({ success: false, message: 'The ACP manifest is not available from this server.' });
    }
    res.set('Content-Type', 'application/json; charset=utf-8');
    res.set('Cache-Control', 'public, max-age=600');
    res.set('X-ACP-Protocol', String(manifest.protocol));
    res.set('ETag', `"${manifest.protocol}-${manifest.serial}"`);
    // Archives this server made (acp/repackage.js) are named for the host the client asked.
    return res.send(withArchiveHost(manifest, archiveHostFor({ secure: req.secure, host: req.get('host') })));
})

const withHost = new Map();   // host -> { bytes it was made from, bytes }

function withArchiveHost(manifest, host) {
    const cached = withHost.get(host);
    if (cached?.from === manifest.bytes) return cached.bytes;
    const text = manifest.bytes.toString('utf8');
    const bytes = text.includes(ARCHIVE_ORIGIN_HOST) ? Buffer.from(text.split(ARCHIVE_ORIGIN_HOST).join(host), 'utf8') : manifest.bytes;
    withHost.set(host, { from: manifest.bytes, bytes });
    return bytes;
}

// GET /api/v1/acp/archives/<sha256 of the program>/<name>.zip -- a vendor's bare program download in a
// zip clients can unpack, made by this server (acp/repackage.js). The same bytes for as long as the
// url exists, so it can be cached for good.
router.get('/archives/:sourceSha/:zipName', async (req, res) => {
    const { sourceSha, zipName } = req.params;
    if (!/^[0-9a-f]{64}$/.test(sourceSha))
        return res.status(404).send({ success: false, message: 'No such archive on this server.' });
    // Another instance may have offered it while this one is still making it: the same bytes, so wait.
    if (!repackagedFile(sourceSha, zipName))
        await repackaging(sourceSha)?.catch(() => null);
    const file = repackagedFile(sourceSha, zipName);
    if (!file)
        return res.status(404).send({ success: false, message: 'No such archive on this server.' });
    res.set('Content-Type', 'application/zip');
    res.set('Cache-Control', 'public, max-age=31536000, immutable');
    return res.sendFile(file);
})

export default router;
