/**
 * Downloads clients cannot unpack, made into archives they can. Clients install a binary agent by
 * unpacking its download with tar (Windows' bsdtar reads .zip too); a vendor that ships the program
 * itself (Antigravity's Windows build is a bare .exe from 1.5.32) would make that fail. For an agent
 * that opts in (installable.<id>.repackageBareDownloads), this server downloads the program, checks
 * it against the registry's sha256, puts it alone in a zip and serves that zip
 * (GET /api/v1/acp/archives/<sha256 of the program>/<name>.zip).
 *
 * The zip is the same bytes wherever it is made -- fixed time stamp, fixed attributes, one entry --
 * so every instance of this server, and every restart, offers the same sha256 for the same program.
 * The manifest names the zip under ARCHIVE_ORIGIN_HOST, replaced when it is served by the host the
 * client asked (archiveHostFor), so each deployment hands out its own copy.
 */

import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'fs';
import { createHash } from 'crypto';
import { crc32, createDeflateRaw } from 'zlib';
import { pipeline } from 'stream/promises';
import { Readable } from 'stream';
import { tmpdir } from 'os';
import { join } from 'path';

// What clients can unpack (tar -xf, which reads .zip too).
const ARCHIVE_PATH = /\.(zip|tar|tgz|tar\.gz|txz|tar\.xz|tbz2?|tar\.bz2)$/i;

export function isArchiveUrl(url) {
  try {
    return ARCHIVE_PATH.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

export const ARCHIVE_ORIGIN_HOST = 'acp-archive-origin.invalid';
const DEFAULT_PUBLIC_HOST = 'ai.iseesystems.com';
const SHA256 = /^[0-9a-f]{64}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const ready = new Map();     // program url -> { sourceSha, name, sha256, file }
const working = new Map();   // program sha256 -> promise of the entry

function archiveDir() {
  return process.env.ACP_ARCHIVE_DIR || join(tmpdir(), 'sd-ai-acp-archives');
}

/** The program a registry cmd names: no folder ("./dist\\agy.exe" -> "agy.exe"). */
export function programName(cmd) {
  return (cmd || '').split(/[\\/]/).pop();
}

export function repackagedUrl(sourceSha, name) {
  return `https://${ARCHIVE_ORIGIN_HOST}/api/v1/acp/archives/${sourceSha}/${name}.zip`;
}

/** The zip made for this program url, once it is ready: { sourceSha, name, sha256, file }. */
export function repackaged(url) {
  return ready.get(url);
}

/** The file to answer GET /archives/<sourceSha>/<zipName> with, or null. */
export function repackagedFile(sourceSha, zipName) {
  for (const entry of ready.values())
    if (entry.sourceSha === sourceSha && `${entry.name}.zip` === zipName && existsSync(entry.file)) return entry.file;
  return null;
}

/** The zip for this program being made right now (resolves to its entry), or null. */
export function repackaging(sourceSha) {
  return working.get(sourceSha) || null;
}

/**
 * The host a served manifest names for repackaged archives: ACP_PUBLIC_HOST when set, else the
 * host the client asked over HTTPS when it is isee's, else ai.iseesystems.com. Never an arbitrary
 * Host header: the manifest is cacheable.
 */
export function archiveHostFor({ secure, host }) {
  if (process.env.ACP_PUBLIC_HOST) return process.env.ACP_PUBLIC_HOST;
  const name = (host || '').toLowerCase();
  if (secure && /^([a-z0-9-]+\.)*iseesystems\.com(:\d+)?$/.test(name)) return name;
  return DEFAULT_PUBLIC_HOST;
}

/** The targets of opted-in agents that need a zip and have none yet: [{ url, sha256, name }]. */
export function bareDownloads(registry, installable = {}) {
  const wanted = [];
  for (const agent of registry) {
    const options = installable[agent.id];
    if (!options?.repackageBareDownloads) continue;
    for (const binary of Object.values(agent.distribution?.binary || {})) {
      const url = binary.archive;
      if (typeof url !== 'string' || !url.startsWith('https://') || isArchiveUrl(url) || ready.has(url)) continue;
      const sha256 = binary.sha256 || options.sha256?.[url];
      const name = programName(binary.cmd);
      if (!SHA256.test(sha256 || '') || !NAME.test(name)) continue;   // nothing to check it against
      if (!wanted.some(w => w.url === url)) wanted.push({ url, sha256, name });
    }
  }
  return wanted;
}

async function hashFile(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function downloadTo(url, file, { fetchImpl = fetch, timeoutMs = 30 * 60 * 1000 } = {}) {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  await pipeline(Readable.fromWeb(response.body), createWriteStream(file));
}

/**
 * A zip holding one file, name, made from source: deflated, its time stamp 1980-01-01 00:00 and its
 * mode 0755 (so a program unpacked on mac or linux can run), so the same file always makes the same
 * bytes.
 */
export async function zipSingleFile(source, name, dest) {
  const size = statSync(source).size;
  if (size >= 0xffffffff) throw new Error('too large for a zip without zip64');
  let crc = 0;
  for await (const chunk of createReadStream(source)) crc = crc32(chunk, crc);
  const deflated = dest + '.deflate';
  try {
    await pipeline(createReadStream(source), createDeflateRaw({ level: 9 }), createWriteStream(deflated));
    const compressed = statSync(deflated).size;
    const nameBytes = Buffer.from(name, 'utf8');
    const DOS_DATE = (1 << 5) | 1;   // 1980-01-01
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);          // version needed
    local.writeUInt16LE(0, 6);           // flags
    local.writeUInt16LE(8, 8);           // deflate
    local.writeUInt16LE(0, 10);          // time
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc >>> 0, 14);
    local.writeUInt32LE(compressed, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);          // extra
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4);    // made by: unix, 2.0 (so the mode below is read)
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc >>> 0, 16);
    central.writeUInt32LE(compressed, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30);        // extra
    central.writeUInt16LE(0, 32);        // comment
    central.writeUInt16LE(0, 34);        // disk
    central.writeUInt16LE(0, 36);        // internal attributes
    central.writeUInt32LE((0o100755 << 16) >>> 0, 38);
    central.writeUInt32LE(0, 42);        // local header offset
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(1, 8);
    end.writeUInt16LE(1, 10);
    end.writeUInt32LE(central.length + nameBytes.length, 12);
    end.writeUInt32LE(local.length + nameBytes.length + compressed, 16);
    await pipeline(async function* () {
      yield local;
      yield nameBytes;
      yield* createReadStream(deflated);
      yield central;
      yield nameBytes;
      yield end;
    }, createWriteStream(dest));
  } finally {
    rmSync(deflated, { force: true });
  }
}

/** Makes (or finds, from an earlier run) the zip for one program; checked against its sha256 first. */
function repackage({ url, sha256, name }, { download = downloadTo } = {}) {
  if (!working.has(sha256)) {
    working.set(sha256, (async () => {
      const dir = archiveDir();
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `${sha256}-${name}.zip`);
      if (!existsSync(file)) {
        const program = join(dir, `${sha256}.download`);
        try {
          await download(url, program);
          const got = await hashFile(program);
          if (got !== sha256) throw new Error(`sha256 ${got} is not the registry's ${sha256}`);
          await zipSingleFile(program, name, file + '.part');
          renameSync(file + '.part', file);
        } finally {
          rmSync(program, { force: true });
          rmSync(file + '.part', { force: true });
        }
      }
      const entry = { sourceSha: sha256, name, sha256: await hashFile(file), file };
      ready.set(url, entry);
      return entry;
    })().finally(() => working.delete(sha256)));
  }
  return working.get(sha256);
}

/**
 * Makes the zips that opted-in agents still need, one at a time. Returns how many became ready; one
 * that fails (unreachable, or not the program the registry describes) is tried again next time.
 */
export async function repackageBareDownloads(registry, installable = {}, { download = downloadTo, log = () => {} } = {}) {
  let made = 0;
  for (const wanted of bareDownloads(registry, installable)) {
    try {
      const entry = await repackage(wanted, { download });
      made++;
      log(`ACP download ${wanted.url}: served as a zip, sha256 ${entry.sha256}`);
    } catch (error) {
      log(`ACP download ${wanted.url}: could not make a zip (${error.message}); trying again on the next refresh`);
    }
  }
  return made;
}

/** Tests only. */
export function forgetRepackaged() {
  ready.clear();
}
