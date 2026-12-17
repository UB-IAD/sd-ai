/**
 * Builds the ACP manifest -- the data that tells a client application which ACP assistants it can offer
 * (Claude Code, Codex, Gemini CLI, ...), how to launch each one, and which sd-ai agents (Socrates,
 * Merlin, Themis, Athena) it can load as personas.
 *
 * Sources, all inside this repo or public:
 *   - agent/config/*.md      -> personas (this repo's own agent prompts, so they never drift)
 *   - the ACP Registry       -> agents (github.com/agentclientprotocol/registry), fetched live,
 *                               with acp/registry-snapshot.json as the offline fallback
 *   - acp/client.config.json -> everything else (overrides, defaults, tooltips, permissions)
 *
 * An npx entry becomes the executable that package installs, a binary entry its executable name, a
 * uvx entry the package name, and the client offers the entry when that executable is installed on
 * the user's machine. For the agents listed in client.config.json "installable" the entry also says
 * how the client can install it itself ("install", see installFor): generic download and run steps,
 * exact versions and checksums only, into a folder of the client's own.
 *
 * Pure apart from fetchRegistry/loadPersonas; signing is in signManifest.js.
 */

import { readFileSync, readdirSync, existsSync, writeFileSync } from 'fs';
import { createHash } from 'crypto';
import { tmpdir } from 'os';
import { join, dirname, basename } from 'path';
import { fileURLToPath } from 'url';
import { isArchiveUrl, repackaged, repackagedUrl, repackageBareDownloads } from './repackage.js';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = join(HERE, '..');
/**
 * The manifest protocol (see README.md, "Protocol"). Bump only for a change a client that speaks the
 * previous protocol would misread; additions within a protocol need no bump, because clients ignore
 * what they do not know. When it is bumped, keep building the old protocol (BUILDERS) for as long as
 * those clients are supported, and raise compatibility.minProtocol when they are not.
 */
export const PROTOCOL = 1;

const REGISTRY_INDEX = 'https://api.github.com/repos/agentclientprotocol/registry/contents/';
const REGISTRY_RAW = 'https://raw.githubusercontent.com/agentclientprotocol/registry/main/';
const NPM_REGISTRY = 'https://registry.npmjs.org/';

// The launch rules clients apply: a bare executable name, and arguments a shell could not misread.
// An entry that breaks them would be dropped by the client anyway; dropping it here keeps the manifest
// honest about what clients will offer.
const BARE_COMMAND = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/;
const UNSAFE_ARG = /[\x00-\x1f;&|<>`$"'^%!()\\*?[\]{}~]/;

export function validCommand(command) {
  return typeof command === 'string' && BARE_COMMAND.test(command);
}

export function validArgs(args) {
  return Array.isArray(args) && args.every(a => typeof a === 'string' && a.length > 0 && a.length <= 256 && !UNSAFE_ARG.test(a));
}

// "Agent" means sd-ai's agents (Socrates, Merlin, ...); the assistant is named for itself.
export function displayName(name) {
  return name.replace(/\s+(Agent|ACP|CLI Agent)$/, '').trim() || name;
}

// "@scope/name@1.2.3" -> "@scope/name"; "name==1.0" -> "name"
export function stripVersion(pkg) {
  if (pkg.startsWith('@')) {
    const [scope, rest] = pkg.slice(1).split('/');
    return '@' + scope + '/' + rest.split('@')[0];
  }
  return pkg.split(/@|==|>=|<=|~=/)[0];
}

/** The executable a package's `bin` installs, or null when it installs none or several. */
export function binFromPackageJson(pkg, packageJson) {
  const bin = packageJson?.bin;
  if (typeof bin === 'string') return stripVersion(pkg).split('/').pop();
  if (bin && typeof bin === 'object') {
    const names = Object.keys(bin);
    if (names.length === 1) return names[0];
    const acp = names.filter(n => n.includes('acp'));
    if (acp.length === 1) return acp[0];
  }
  return null;
}

async function fetchJson(url, timeoutMs = 15000) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { 'User-Agent': 'sd-ai-acp-manifest' } });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.json();
}

async function fetchText(url, timeoutMs = 15000) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { 'User-Agent': 'sd-ai-acp-manifest' } });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.text();
}

async function npmBin(pkg) {
  const name = stripVersion(pkg);
  const version = pkg.slice(name.length).replace(/^@/, '') || 'latest';
  try {
    const meta = await fetchJson(NPM_REGISTRY + name.replace('/', '%2F') + '/' + version);
    return binFromPackageJson(pkg, meta);
  } catch {
    return null;
  }
}

/** Fetches every agent.json in the ACP Registry, with its npm executable resolved. */
export async function fetchRegistry() {
  const index = await fetchJson(REGISTRY_INDEX);
  const ids = index.filter(e => e.type === 'dir' && !e.name.startsWith('.')).map(e => e.name);
  const agents = (await Promise.all(ids.map(async id => {
    try {
      return await fetchJson(REGISTRY_RAW + id + '/agent.json');
    } catch {
      return null;
    }
  }))).filter(Boolean);
  // The npm executable is not in the registry; record it so the snapshot is self-sufficient.
  await Promise.all(agents.map(async agent => {
    if (agent.distribution?.npx) agent._npmBin = await npmBin(agent.distribution.npx.package);
  }));
  return agents.sort((a, b) => a.id.localeCompare(b.id));
}

export function loadRegistrySnapshot() {
  return JSON.parse(readFileSync(join(HERE, 'registry-snapshot.json'), 'utf8'));
}

// A binary target's executable as the client names it: no directory (registry cmds use / and \), and
// no Windows extension, which the client's search adds back (.exe, then a .cmd / .bat shim).
export function binaryCommand(cmd) {
  return (cmd || '').split(/[\\/]/).pop().replace(/\.(exe|cmd|bat)$/i, '');
}

// Client platform -> registry targets, the first one present used (the arm build on mac, x86 elsewhere).
const BINARY_TARGETS = {
  mac: ['darwin-aarch64', 'darwin-x86_64'],
  windows: ['windows-x86_64', 'windows-aarch64'],
  linux: ['linux-x86_64', 'linux-aarch64'],
};

// A download that is the program itself (Antigravity 1.5.32's Windows build is a bare .exe) is not an
// archive: clients unpack with tar, which refuses it. isArchiveUrl lives with the repackaging.
export { isArchiveUrl };

/**
 * The registry entry as this server offers it. Each binary target whose download is not an archive
 * becomes, in order:
 *   - the zip this server made of that very program (repackage.js; installable.<id>.repackageBareDownloads),
 *     once it is ready -- the registry's release, cmd and args, from this server;
 *   - else the one configured in installable.<id>.fallbackArchives.<target> -- { version, archive,
 *     sha256, cmd, args } of an earlier release that was an archive -- installed and launched alike;
 *   - else left as it is (archiveStep then leaves it out of the install).
 */
export function withArchiveFallbacks(agent, options = {}) {
  const binary = agent.distribution?.binary;
  const fallbacks = options.fallbackArchives || {};
  if (!binary) return agent;
  for (const [target, fallback] of Object.entries(fallbacks)) {
    const where = `installable.${agent.id}.fallbackArchives.${target}`;
    if (!Object.values(BINARY_TARGETS).flat().includes(target)) throw new Error(`${where}: unknown target`);
    if (!fallback.archive?.startsWith('https://') || !isArchiveUrl(fallback.archive) || !SHA256.test(fallback.sha256 || '')
        || !fallback.cmd || !fallback.version || !validArgs(fallback.args || []))
      throw new Error(`${where}: needs version, an https archive with its sha256, cmd and plain args`);
  }
  const replaced = { ...binary };
  let changed = false;
  for (const [target, entry] of Object.entries(binary)) {
    if (typeof entry.archive !== 'string' || isArchiveUrl(entry.archive)) continue;
    const zip = options.repackageBareDownloads ? repackaged(entry.archive) : undefined;
    const fallback = fallbacks[target];
    if (zip) {
      replaced[target] = { ...entry, archive: repackagedUrl(zip.sourceSha, zip.name), sha256: zip.sha256, cmd: `./${zip.name}` };
    } else if (fallback) {
      replaced[target] = { archive: fallback.archive, sha256: fallback.sha256, cmd: fallback.cmd, args: fallback.args || [],
                           version: fallback.version };
    } else {
      continue;
    }
    changed = true;
  }
  return changed ? { ...agent, distribution: { ...agent.distribution, binary: replaced } } : agent;
}

/**
 * A binary entry's executable and arguments on each platform where they differ from the mac ones, e.g.
 * Antigravity's agy_acp_server.exe on Windows and its --uid= on linux. Clients use them as
 * "commandByPlatform" and "argsByPlatform".
 */
export function launchByPlatform(agent) {
  const binary = agent.distribution?.binary;
  const commandByPlatform = {};
  const argsByPlatform = {};
  if (!binary) return { commandByPlatform, argsByPlatform };
  const [command, args] = launchFor(agent);
  for (const [platform, targets] of Object.entries(BINARY_TARGETS)) {
    const target = targets.map(t => binary[t]).find(Boolean);
    if (!target) continue;
    const name = binaryCommand(target.cmd);
    if (name && name !== command && validCommand(name)) commandByPlatform[platform] = name;
    const platformArgs = target.args || [];
    if (JSON.stringify(platformArgs) !== JSON.stringify(args) && validArgs(platformArgs)) argsByPlatform[platform] = platformArgs;
  }
  return { commandByPlatform, argsByPlatform };
}

/** [command, args, how] for a registry entry; command is null when the client cannot launch it. */
export function launchFor(agent) {
  const dist = agent.distribution || {};
  if (dist.binary) {
    const target = dist.binary['darwin-aarch64'] || Object.values(dist.binary)[0] || {};
    return [binaryCommand(target.cmd), target.args || [], 'binary'];
  }
  if (dist.npx) return [agent._npmBin || null, dist.npx.args || [], 'npm:' + stripVersion(dist.npx.package)];
  if (dist.uvx) {
    const pkg = stripVersion(dist.uvx.package);
    return [pkg, dist.uvx.args || [], 'uv:' + pkg];
  }
  return [null, [], 'no distribution the client can use'];
}

// What an install step may name: one exact npm version (a range or a tag would install something
// nobody looked at), an https download with its sha256, and environment variables in the launch
// rules' character set.
const PINNED_NPM = /^(@[a-z0-9][a-z0-9._-]{0,63}\/)?[a-z0-9][a-z0-9._-]{0,127}@\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const SHA256 = /^[0-9a-f]{64}$/;
const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;
const SAFE_RELATIVE_DIR = /^([A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*)?$/;

export function validPinnedPackage(spec) {
  return typeof spec === 'string' && PINNED_NPM.test(spec);
}

// A template in an install step, as clients check it: placeholders ({agent}, {temp},
// {runtime:<name>}) and between them only the launch rules' safe characters.
const TEMPLATE_PLACEHOLDER = /\{(agent|temp|runtime:[a-z0-9_-]{1,32})\}/g;
const TEMPLATE_TEXT = /^[A-Za-z0-9._=:/@+, -]*$/;
const INSIDE_INSTALL = /^\{(agent|runtime:[a-z0-9_-]{1,32})\}(\/|$)/;

export function validTemplate(text) {
  return typeof text === 'string' && text.length <= 1024 && TEMPLATE_TEXT.test(text.replace(TEMPLATE_PLACEHOLDER, ''));
}

function insideInstall(path) {
  return validTemplate(path) && INSIDE_INSTALL.test(path) && !path.split('/').includes('..');
}

/**
 * Checks an install as clients will, so a manifest never says something they would refuse: a
 * mistake in this repo, so the build fails. Each platform's byPlatform override is checked too.
 */
export function checkInstall(install, where) {
  for (const step of install.steps) {
    for (const variant of [step, ...Object.values(step.byPlatform || {}).map(o => ({ ...step, ...o }))]) {
      const bad = why => { throw new Error(`${where}: ${step.label || step.kind}: ${why}`); };
      if (!variant.label) bad('no label');
      if (variant.kind === 'download') {
        for (const a of Object.values(variant.archives || {}))
          if (!a.url?.startsWith('https://') || !SHA256.test(a.sha256 || '') || ('bin' in a && (!SAFE_RELATIVE_DIR.test(a.bin) || a.bin.split('/').includes('..'))))
            bad('archive is not https with its sha256 and a plain bin');
      } else if (variant.kind === 'run') {
        if (!insideInstall(variant.program)) bad('program is not inside the install');
        if (!(variant.args || []).every(validTemplate)) bad('an argument a client would refuse');
        if (!(variant.path || []).every(insideInstall)) bad('a path folder outside the install');
        for (const [name, value] of Object.entries(variant.env || {}))
          if (!ENV_NAME.test(name) || !validTemplate(value)) bad('an env entry a client would refuse');
      } else {
        bad(`unknown kind "${variant.kind}"`);
      }
    }
  }
  return install;
}

/**
 * Downloads a runtime the client installs for agents that need one (node for npm packages), from
 * client.config.json "runtimes", into a folder of its own that every agent on it shares. archives:
 * per registry target (darwin-aarch64, windows-x86_64, ...) the https url, its sha256, and bin, the
 * folder of the runtime's programs once the archive's single top-level folder is removed ("" for the
 * top). A bad entry is a mistake in this repo: the build fails.
 */
export function runtimeStep(name, runtime) {
  if (!runtime || typeof runtime.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(runtime.version))
    throw new Error(`runtimes.${name}: needs an exact "version"`);
  const archives = {};
  for (const [target, archive] of Object.entries(runtime.archives || {})) {
    if (!Object.values(BINARY_TARGETS).flat().includes(target))
      throw new Error(`runtimes.${name}.archives: unknown target "${target}"`);
    if (typeof archive.url !== 'string' || !archive.url.startsWith('https://') || !SHA256.test(archive.sha256 || '')
        || !SAFE_RELATIVE_DIR.test(archive.bin ?? '') || (archive.bin ?? '').split('/').includes('..'))
      throw new Error(`runtimes.${name}.archives.${target}: needs an https url, its sha256 and a plain relative bin`);
    archives[target] = { url: archive.url, sha256: archive.sha256, bin: archive.bin ?? '' };
  }
  if (!Object.keys(archives).length) throw new Error(`runtimes.${name}: no archives`);
  const host = new URL(Object.values(archives)[0].url).host;
  return {
    kind: 'download', label: `${runtime.displayName || name} ${runtime.version} (from ${host})`,
    into: 'runtime', name, version: runtime.version, strip: true, archives,
  };
}

/**
 * Installs exact npm package versions into the agent's folder, by the node runtime's own npm, from
 * the public registry, with none of the user's npm configuration (only their proxy reaches it).
 */
export function npmStep(packages) {
  const args = npmCli => [npmCli, 'install', '--prefix', '{agent}', '--omit=dev', '--no-audit', '--no-fund',
    '--no-update-notifier', '--loglevel=error', '--registry=https://registry.npmjs.org/',
    '--userconfig={temp}/npmrc-user', '--globalconfig={temp}/npmrc-global', '--cache={temp}/npm-cache', ...packages];
  return {
    kind: 'run',
    label: packages.map(p => { const at = p.lastIndexOf('@'); return `${p.slice(0, at)} ${p.slice(at + 1)}`; }).join(', ') + ' (from npmjs.com)',
    program: '{runtime:node}/bin/node',
    args: args('{runtime:node}/lib/node_modules/npm/bin/npm-cli.js'),
    clearEnv: ['npm_config_*', 'NODE_OPTIONS', 'NODE_PATH'],
    path: ['{agent}/node_modules/.bin'],
    byPlatform: { windows: { program: '{runtime:node}/node.exe', args: args('{runtime:node}/node_modules/npm/bin/npm-cli.js') } },
  };
}

/**
 * How a client installs an agent itself, or undefined when it does not (the agent is not in
 * "installable", or nothing exact to install: no pinned version, no checksum).
 *
 * Clients run two generic kinds of step, so how an agent is installed is decided here, never in a
 * client (see README.md, "Installing an assistant for the user"):
 *
 *   { kind: 'download', label, archives, into: 'agent' | 'runtime', name, version, strip }
 *   { kind: 'run', label, program, args, env, clearEnv, path, timeoutMinutes, byPlatform }
 *
 * An npx agent is node (runtimeStep) and then npm (npmStep); a binary agent its own archive
 * (archiveStep). A uvx agent would be uv's archive and then `uv tool install` into {agent}, with no
 * client change; it is not generated yet. env: variables set when the agent is launched from the
 * install (Claude Code's own updater off: the client owns that version).
 */
export function installFor(agent, installable = {}, runtimes = {}) {
  const options = installable[agent.id];
  if (!options) return undefined;
  let install;
  if (agent.distribution?.npx) {
    const packages = [agent.distribution.npx.package, ...(options.extraPackages || []).map(extraPackageFallback)];
    if (!packages.every(validPinnedPackage)) return undefined;
    install = { steps: [runtimeStep('node', runtimes.node), npmStep(packages)] };
  } else if (agent.distribution?.binary) {
    const step = archiveStep(agent, options.sha256);
    if (!step) return undefined;
    install = { steps: [step] };
  } else {
    return undefined;
  }
  const env = options.env || {};
  for (const [name, value] of Object.entries(env)) {
    if (!ENV_NAME.test(name) || !validArgs([value]))
      throw new Error(`installable.${agent.id}.env.${name}: not NAME -> plain value`);
  }
  if (Object.keys(env).length) install.env = env;
  return checkInstall(install, `installable.${agent.id}`);
}

/**
 * A binary agent's own archive, downloaded into its folder and unpacked as the registry lays it out
 * (its cmd is relative to the archive's root, so nothing is stripped): per registry target its https
 * url, its sha256 -- the registry's, or for an entry that gives none, the one pinned for that exact
 * url in client.config.json (installable.<id>.sha256: { url: sha256 }) -- and bin, the folder its
 * program is in. A target with no checksum is left out, so a new release the registry points at is
 * not offered until its archives are pinned. Null when no target is left.
 */
export function archiveStep(agent, pinned = {}) {
  const archives = {};
  for (const [target, binary] of Object.entries(agent.distribution?.binary || {})) {
    if (!Object.values(BINARY_TARGETS).flat().includes(target)) continue;
    const url = binary.archive;
    // The registry's, else one pinned here, else the one this server worked out itself (hashMissingArchives).
    // A pinned hash wins, and one that disagrees with the worked-out hash drops the target: the vendor's
    // file changed under an unchanged url, which no client should be handed.
    const learned = archiveHashes.get(url);
    if (pinned[url] && learned && pinned[url] !== learned) continue;
    const sha256 = binary.sha256 || pinned[url] || learned;
    const parts = (binary.cmd || '').replace(/\\/g, '/').split('/').filter(p => p && p !== '.');
    const bin = parts.slice(0, -1).join('/');
    if (typeof url !== 'string' || !url.startsWith('https://') || !isArchiveUrl(url) || !SHA256.test(sha256 || '')) continue;
    if (!parts.length || !SAFE_RELATIVE_DIR.test(bin) || parts.includes('..')) continue;
    archives[target] = { url, sha256, bin };
  }
  if (!Object.keys(archives).length) return null;
  const binary = agent.distribution.binary;
  const label = targets => {
    const version = binary[targets[0]].version || agent.version;
    return `${agent.name || agent.id}${version ? ` ${version}` : ''} (from ${new URL(archives[targets[0]].url).host})`;
  };
  const step = { kind: 'download', label: label(Object.keys(archives)), into: 'agent', archives };
  // A platform on another release (withArchiveFallbacks), or from another host, says so in its own label.
  const byPlatform = {};
  for (const [platform, targets] of Object.entries(BINARY_TARGETS)) {
    const present = targets.filter(t => archives[t]);
    if (present.length && label(present) !== step.label) byPlatform[platform] = { label: label(present) };
  }
  if (Object.keys(byPlatform).length) step.byPlatform = byPlatform;
  return step;
}

/**
 * Checksums for installable binary agents whose registry archives carry none (Antigravity's): url ->
 * sha256, worked out by downloading each archive once (hashMissingArchives). Clients then refuse any
 * bytes but these, so every client installs exactly what this server saw over HTTPS from the vendor.
 * This is what keeps such an agent installable across the vendor's releases with nobody pinning
 * hashes by hand; a hash pinned in client.config.json still wins. Kept in a file as well, so a
 * restart does not download every archive again.
 */
const archiveHashes = new Map();
const hashing = new Map();   // url -> the download hashing it now
const ARCHIVE_HASH_CACHE = process.env.ACP_ARCHIVE_HASH_CACHE || join(tmpdir(), 'sd-ai-acp-archive-hashes.json');
const MAX_ARCHIVE_BYTES = 2 * 1024 * 1024 * 1024;

function loadArchiveHashes() {
  try {
    for (const [url, sha256] of Object.entries(JSON.parse(readFileSync(ARCHIVE_HASH_CACHE, 'utf8'))))
      if (url.startsWith('https://') && SHA256.test(sha256)) archiveHashes.set(url, sha256);
  } catch { /* none yet */ }
}
loadArchiveHashes();

export function learnedArchiveHash(url) {
  return archiveHashes.get(url);
}

/** The sha256 of what url serves, streamed: never held in memory or written to disk. */
export async function hashArchive(url, { fetchImpl = fetch, timeoutMs = 15 * 60 * 1000 } = {}) {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), headers: { 'User-Agent': 'sd-ai-acp-manifest' } });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > MAX_ARCHIVE_BYTES) throw new Error(`${url}: larger than ${MAX_ARCHIVE_BYTES} bytes`);
    hash.update(chunk);
  }
  return hash.digest('hex');
}

/**
 * Works out the checksum of every https archive an installable binary agent's registry entry gives
 * none for (and none is pinned or already known), one at a time. Returns how many it learned; one
 * that fails is tried again next time.
 */
export async function hashMissingArchives(registry, installable = {}, { hash = hashArchive, log = () => {} } = {}) {
  let learned = 0;
  for (const agent of registry) {
    if (!installable[agent.id]) continue;
    const pinned = installable[agent.id].sha256 || {};
    for (const binary of Object.values(agent.distribution?.binary || {})) {
      const url = binary.archive;
      if (typeof url !== 'string' || !url.startsWith('https://') || !isArchiveUrl(url) || binary.sha256 || archiveHashes.has(url)) continue;
      try {
        // One download per url, however many builds want it at once.
        if (!hashing.has(url)) hashing.set(url, hash(url).finally(() => hashing.delete(url)));
        const sha256 = await hashing.get(url);
        // New to this caller either way, so it counts: the caller that rebuilds on what it learned
        // may be the one that only waited for another's download.
        learned++;
        if (archiveHashes.has(url)) continue;   // recorded by the caller that started the download
        archiveHashes.set(url, sha256);
        if (pinned[url] && pinned[url] !== sha256) log(`ACP archive ${url}: sha256 ${sha256} is not the pinned ${pinned[url]}; not offered`);
        else log(`ACP archive ${url}: sha256 ${sha256}`);
      } catch (error) {
        log(`ACP archive ${url}: could not hash (${error.message}); trying again on the next refresh`);
      }
    }
  }
  if (learned && process.env.JEST_WORKER_ID === undefined) {
    try {
      writeFileSync(ARCHIVE_HASH_CACHE, JSON.stringify(Object.fromEntries(archiveHashes), null, 2));
    } catch { /* the cache is only a saving */ }
  }
  return learned;
}

/** Tests only. */
export function forgetArchiveHashes() {
  archiveHashes.clear();
}

/**
 * An extra package an agent's install needs beside its own, as client.config.json gives it: an exact
 * "name@version", or one whose version follows the agent's own package -- {package, versionFrom:
 * {dependency, field}, fallback}: the version is the field of that dependency's package.json, at the
 * version the agent's package depends on. Claude Code follows claude-agent-acp that way, through the
 * claudeCodeVersion its Agent SDK was made for, so the two are always the pair Anthropic shipped
 * together. resolveExtraPackages works it out (network); without it, the fallback.
 */
export function extraPackageFallback(extra) {
  return typeof extra === 'string' ? extra : `${extra.package}@${extra.fallback}`;
}

const EXACT_VERSION = /^=?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;

/**
 * The version npm installs today for a dependency range a package.json gives: an exact version as is;
 * ^x.y.z and ~x.y.z as the newest stable release they allow; anything else, undefined.
 */
export async function versionForRange(name, range, { fetchJsonImpl = fetchJson } = {}) {
  const exact = EXACT_VERSION.exec(range);
  if (exact) return exact[1];
  const loose = /^([\^~])(\d+)\.(\d+)\.(\d+)$/.exec(range);
  if (!loose) return undefined;
  const [op, major, minor, patch] = [loose[1], Number(loose[2]), Number(loose[3]), Number(loose[4])];
  const allows = ([a, b, c]) => {
    if (a !== major || (a - major || b - minor || c - patch) < 0) return false;
    if (op === '~' || major === 0) return b === minor && (op === '~' || minor > 0 || c === patch);
    return true;
  };
  const packument = await fetchJsonImpl(NPM_REGISTRY + name.replace('/', '%2F'));
  const newest = Object.keys(packument.versions || {})
    .filter(version => /^\d+\.\d+\.\d+$/.test(version))
    .map(version => version.split('.').map(Number))
    .filter(allows)
    .sort((x, y) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2])
    .pop();
  return newest?.join('.');
}

/**
 * The exact packages one extra package comes to. Following its agent through a dependency the agent
 * only gives a range for, that dependency is pinned beside it, at the version it was worked out from:
 * npm then installs that one rather than a newer release made for another Claude Code.
 */
export async function resolveExtraPackages(agentPackage, extra, { fetchJsonImpl = fetchJson } = {}) {
  if (typeof extra === 'string') return [extra];
  try {
    const name = stripVersion(agentPackage);
    const meta = await fetchJsonImpl(NPM_REGISTRY + name.replace('/', '%2F') + '/' + agentPackage.slice(name.length + 1));
    const dependency = extra.versionFrom.dependency;
    const range = String(meta.dependencies?.[dependency] || '');
    const depVersion = await versionForRange(dependency, range, { fetchJsonImpl });
    if (!depVersion) return [extraPackageFallback(extra)];
    const dep = await fetchJsonImpl(NPM_REGISTRY + dependency.replace('/', '%2F') + '/' + depVersion);
    const specs = [`${extra.package}@${dep[extra.versionFrom.field]}`];
    if (!EXACT_VERSION.test(range)) specs.unshift(`${dependency}@${depVersion}`);
    return specs.every(validPinnedPackage) ? specs : [extraPackageFallback(extra)];
  } catch {
    return [extraPackageFallback(extra)];
  }
}

/**
 * The newest release of a runtime's line, when its config says to track one ({track: {major, dist}}):
 * Node's newest 24.x from nodejs.org, its archives' urls moved to that version and their checksums
 * read from the release's own SHASUMS256.txt. All or nothing: a release missing one of the archives
 * keeps the pinned one, as does any failure to reach nodejs.org.
 */
export async function resolveNodeRuntime(runtime, { fetchJsonImpl = fetchJson, fetchTextImpl = fetchText } = {}) {
  const track = runtime?.track;
  if (!track?.major || !track?.dist?.startsWith('https://')) return runtime;
  const index = await fetchJsonImpl(track.dist + 'index.json');
  const newest = index.find(release => release.version?.startsWith(`v${track.major}.`));
  const version = newest?.version.slice(1);
  if (!version || !/^\d+\.\d+\.\d+$/.test(version) || version === runtime.version) return runtime;
  const sums = new Map((await fetchTextImpl(`${track.dist}v${version}/SHASUMS256.txt`)).split('\n')
    .map(line => line.trim().split(/\s+/)).filter(parts => parts.length === 2).map(([sha, file]) => [file, sha]));
  const archives = {};
  for (const [target, archive] of Object.entries(runtime.archives || {})) {
    const url = archive.url.split(runtime.version).join(version);
    const sha256 = sums.get(url.split('/').pop());
    if (!url.startsWith(track.dist) || !SHA256.test(sha256 || '')) return runtime;
    archives[target] = { ...archive, url, sha256 };
  }
  return { ...runtime, version, archives };
}

/**
 * client.config.json as the build should use it, with everything that moves on worked out from
 * the network: the tracked runtimes' newest releases, extra packages that follow their agent, and
 * the checksums of new archives (hashMissingArchives) and zips of bare program downloads
 * (repackageBareDownloads) -- waited for up to hashDeadlineMs, and left
 * running past it). What cannot be worked out stays as configured.
 */
export async function resolveInstalls(registry, config, { fetchJsonImpl = fetchJson, fetchTextImpl = fetchText, hash = hashArchive,
                                                           download = undefined, log = () => {}, hashDeadlineMs = 3 * 60 * 1000 } = {}) {
  const resolved = structuredClone(config);
  try {
    if (config.runtimes?.node) resolved.runtimes.node = await resolveNodeRuntime(config.runtimes.node, { fetchJsonImpl, fetchTextImpl });
  } catch (error) {
    log(`ACP runtime node: could not check for a newer release (${error.message}); using ${config.runtimes.node.version}`);
  }
  for (const [id, options] of Object.entries(config.installable || {})) {
    const agentPackage = registry.find(agent => agent.id === id)?.distribution?.npx?.package;
    if (!agentPackage || !options.extraPackages) continue;
    resolved.installable[id].extraPackages = (await Promise.all(options.extraPackages.map(extra =>
      resolveExtraPackages(agentPackage, extra, { fetchJsonImpl })))).flat();
  }
  let timer;
  await Promise.race([
    Promise.all([hashMissingArchives(registry, config.installable, { hash, log }),
                 repackageBareDownloads(registry, config.installable, { ...(download ? { download } : {}), log })]),
    new Promise(resolve => { timer = setTimeout(resolve, hashDeadlineMs); }),
  ]);
  clearTimeout(timer);
  return resolved;
}

/**
 * enabledAgents: the registry ids clients offer. The rest are still listed, switched off, so turning
 * one on is a config change here. Omitted, every launchable entry is on. An override's own "enabled"
 * wins over either.
 */
export function buildAgents(registry, overrides = {}, enabledAgents = undefined, { installable = {}, runtimes = {} } = {}) {
  const agents = [];
  const skipped = [];
  const notInstallable = [];   // listed in installable, but with nothing exact to install: worth a warning
  for (const listed of registry) {
    // Installed and launched alike: a platform on a fallback release runs that release's program.
    const agent = withArchiveFallbacks(listed, installable[listed.id]);
    const [command, args] = launchFor(agent);
    const { commandByPlatform, argsByPlatform } = launchByPlatform(agent);
    const install = installFor(agent, installable, runtimes);
    if (installable[agent.id] && !install) notInstallable.push(agent.id);
    const entry = {
      id: agent.id,
      displayName: displayName(agent.name || agent.id),
      enabled: Array.isArray(enabledAgents) ? enabledAgents.includes(agent.id) : true,
      command,
      ...(Object.keys(commandByPlatform).length ? { commandByPlatform } : {}),
      args,
      ...(Object.keys(argsByPlatform).length ? { argsByPlatform } : {}),
      installUrl: agent.website || agent.repository || '',
      signInText: '',
      platforms: ['mac', 'windows', 'linux'],
      ...(install ? { install } : {}),
      ...(overrides[agent.id] || {}),
    };
    if (!validCommand(entry.command) || !validArgs(entry.args)) {
      skipped.push(agent.id);
      continue;
    }
    const clientServices = normalizeClientServices(entry.clientServices);
    if (clientServices) entry.clientServices = clientServices;
    else delete entry.clientServices;
    agents.push(entry);
  }
  return { agents, skipped, notInstallable };
}

/**
 * agentOverrides.<id>.clientServices: whether a client that can offer the agent its own file access
 * and terminals (ACP fs/* and terminal/*) may offer them to this agent --
 * { "fs": false } or { "terminal": false } turns that off for an agent that handles them badly. Only
 * booleans are passed on, and only switches that are off: clients treat anything absent as on, so
 * an override that turns nothing off is left out of the manifest.
 */
export function normalizeClientServices(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out = {};
  for (const key of ['fs', 'terminal']) {
    if (value[key] === false) out[key] = false;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * Python into the install, by the uv runtime: `uv python install` of one minor version, its
 * executables (python, python3, python3.x) in {agent}/bin. None of the user's uv configuration
 * applies (their cache, index or Python folders), and nothing is registered with Windows.
 */
export function uvPythonStep(version) {
  if (typeof version !== 'string' || !/^\d+\.\d+$/.test(version))
    throw new Error('hostRuntimes.python: needs a "pythonVersion" such as "3.13"');
  return {
    kind: 'run', label: `Python ${version} (from github.com/astral-sh/python-build-standalone)`,
    program: '{runtime:uv}/uv', args: ['python', 'install', version, '--default', '--no-registry'],
    env: { UV_PYTHON_INSTALL_DIR: '{agent}/python', UV_PYTHON_BIN_DIR: '{agent}/bin', UV_CACHE_DIR: '{temp}/uv-cache', UV_NO_CONFIG: '1' },
    clearEnv: ['UV_*', 'PYTHONHOME', 'PYTHONPATH'],
    path: ['{agent}/bin'],
    byPlatform: { windows: { program: '{runtime:uv}/uv.exe' } },
  };
}

/**
 * R into the install, by the rig runtime in its user mode, which needs no administrator rights: R in
 * {agent}/<version>, with R and Rscript linked in {agent}. rig's own records (and the pak it would
 * add) stay in {temp}, so nothing is written to the user's home.
 */
export function rigStep() {
  return {
    kind: 'run', label: 'R (from cran.r-project.org)',
    program: '{runtime:rig}/bin/rig', args: ['add', 'release', '--user', '--without-pak', '--no-cache'],
    env: { RIG_R_INSTALL_DIR: '{agent}', RIG_BINARY_DIR: '{agent}', RIG_DOWNLOAD_DIR: '{temp}', HOME: '{temp}', USERPROFILE: '{temp}' },
    clearEnv: ['RIG_*', 'R_HOME', 'R_LIBS', 'R_LIBS_USER'],
    path: ['{agent}'],
    byPlatform: { windows: { program: '{runtime:rig}/bin/rig.exe' } },
  };
}

// How each host runtime is installed, from client.config.json "runtimes" (see hostRuntimes below).
const HOST_RUNTIME_STEPS = {
  uv: (runtimes) => [runtimeStep('uv', runtimes.uv)],
  python: (runtimes, options) => [runtimeStep('uv', runtimes.uv), uvPythonStep(options.pythonVersion)],
  r: (runtimes) => [runtimeStep('rig', runtimes.rig), rigStep()],
  node: (runtimes) => [runtimeStep('node', runtimes.node)],
  git: (runtimes) => [runtimeStep('mingit', runtimes.mingit)],
};

/**
 * client.config.json "hostRuntimes": what a client checks the user's computer for --
 * git, Python, R, the node some agents need -- and how it may install each for the user, when they
 * ask, into its own folder (the same "install" steps as an agent's; see installFor). command is what
 * the install provides, detect the names the client looks for to tell whether one is installed
 * already. An entry whose runtime has no archive for a platform is simply not installable there (git:
 * MinGit is Windows only; clients use the system's own route on macOS and Linux). A bad entry is a
 * mistake in this repo: the build fails.
 */
export function buildHostRuntimes(hostRuntimes = {}, runtimes = {}) {
  const entries = [];
  for (const [id, options] of Object.entries(hostRuntimes)) {
    const steps = HOST_RUNTIME_STEPS[id];
    if (!steps) throw new Error(`hostRuntimes.${id}: no way to install it (known: ${Object.keys(HOST_RUNTIME_STEPS).join(', ')})`);
    const detect = options.detect || [options.command];
    if (!validCommand(options.command) || !detect.every(validCommand)
        || !Object.values(options.commandByPlatform || {}).every(validCommand))
      throw new Error(`hostRuntimes.${id}: command and detect must be bare executable names`);
    const entry = { id, displayName: options.displayName || id, command: options.command };
    if (options.commandByPlatform) entry.commandByPlatform = options.commandByPlatform;
    entry.detect = detect;
    entry.install = checkInstall({ steps: steps(runtimes, options) }, `hostRuntimes.${id}`);
    entries.push(entry);
  }
  return entries;
}

/** One sd-ai agent config (frontmatter + prompt) as a client persona. */
export function parsePersona(fileName, text) {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  if (!match) return null;
  const [, front, body] = match;
  const meta = {};
  const modes = [];
  let inModes = false;
  for (const line of front.split('\n')) {
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (item && inModes) {
      modes.push(item[1].trim());
      continue;
    }
    inModes = false;
    const kv = /^([A-Za-z_]+):\s*"?(.*?)"?\s*$/.exec(line);
    if (kv) {
      meta[kv[1]] = kv[2];
      inModes = kv[1] === 'supported_modes' && kv[2] === '';
    }
  }
  const stem = basename(fileName, '.md');
  const persona = {
    id: stem.toLowerCase(),
    name: meta.name || stem,
    description: meta.description || '',
    mode: modes.length === 1 ? modes[0] : '',
    instructions: body.trim(),
  };
  if (meta.role) persona.role = meta.role;
  return persona;
}

export function loadPersonas(configDir = join(REPO_ROOT, 'agent', 'config')) {
  if (!existsSync(configDir)) return [];
  return readdirSync(configDir)
    .filter(name => name.endsWith('.md'))
    .sort()
    .map(name => parsePersona(name, readFileSync(join(configDir, name), 'utf8')))
    .filter(Boolean);
}

/**
 * The briefs of the LLM engines behind sd-ai's tools, straight from the engines, so the client's
 * stand-ins do the job the way sd-ai's engines do. Over ACP the user's own assistant is the model:
 * The client hands it the brief with the model, loop dominance and behavior, and it does the work.
 */
export async function loadEngineBriefs() {
  const join = (...parts) => parts.filter(p => typeof p === 'string' && p.trim()).join('\n\n');
  const briefs = {};
  try {
    const { default: Seldon } = await import('../engines/seldon/SeldonBrain.js');
    briefs.mentor = join(Seldon.MENTOR_SYSTEM_PROMPT, Seldon.DEFAULT_FEEDBACK_PROMPT, Seldon.DEFAULT_BEHAVIOR_PROMPT);
    briefs.seldon = join(Seldon.DEFAULT_SYSTEM_PROMPT, Seldon.DEFAULT_FEEDBACK_PROMPT, Seldon.DEFAULT_BEHAVIOR_PROMPT);
  } catch { /* engine not present in this build: no brief */ }
  try {
    const { default: AcrossRuns } = await import('../engines/seldon-ile-user/SeldonILEUserBrain.js');
    briefs.acrossRuns = join(AcrossRuns.DEFAULT_SYSTEM_PROMPT, AcrossRuns.DEFAULT_FEEDBACK_PROMPT, AcrossRuns.DEFAULT_BEHAVIOR_PROMPT);
  } catch { /* ignore */ }
  try {
    const { default: Ltm } = await import('../engines/ltm-narrative/LTMNarrativeBrain.js');
    briefs.ltmNarrative = join(Ltm.DEFAULT_SYSTEM_PROMPT, Ltm.DEFAULT_FEEDBACK_PROMPT, Ltm.DEFAULT_BEHAVIOR_PROMPT);
  } catch { /* ignore */ }
  try {
    const { default: Quantitative } = await import('../engines/quantitative/QuantitativeEngineBrain.js');
    briefs.quantitative = join(Quantitative.DEFAULT_SYSTEM_PROMPT);
  } catch { /* ignore */ }
  try {
    const { default: Qualitative } = await import('../engines/qualitative/QualitativeEngineBrain.js');
    briefs.qualitative = join(Qualitative.DEFAULT_SYSTEM_PROMPT, Qualitative.DEFAULT_FEEDBACK_PROMPT);
  } catch { /* ignore */ }
  return briefs;
}

/**
 * The real definitions -- name, description, input schema -- of the sd-ai tools a client stands in
 * for over ACP, straight from this repo's tool code, each with its stand-in recipe from
 * client.config.json "standInTools" (howToRespond, brief, include, acceptsImage), so the
 * agent prompts see exactly the tools they were written for.
 */
export async function loadToolDefinitions(recipes) {
  const { z } = await import('zod');
  const builtin = await import('../agent/tools/builtin/index.js');
  const definitions = [];
  for (const [name, recipe] of Object.entries(recipes || {})) {
    const factory = builtin[factoryName(name)];
    let tool = null;
    try {
      tool = typeof factory === 'function' ? factory() : null;   // factories use their arguments only in handlers
    } catch {
      tool = null;
    }
    if (!tool?.description || !tool?.inputSchema) continue;
    try {
      const inputSchema = z.toJSONSchema(tool.inputSchema);
      delete inputSchema.$schema;
      // A tool whose result is a picture the assistant draws takes it back as imagePath.
      if (recipe.acceptsImage) {
        inputSchema.properties = {
          ...inputSchema.properties,
          imagePath: { type: 'string', description: 'The SVG or PNG you drew. Omit it on the first call to be told how to draw it.' },
        };
      }
      // standIn: how a client serves this tool without sd-ai's server -- see client.config.json.
      // supportedModes: the model types the tool works on, so a client can withhold an sfd-only
      // tool from a causal loop diagram the way sd-ai does. Absent means every mode.
      const definition = { name, description: tool.description, inputSchema, standIn: recipe };
      if (tool.supportedModes) definition.supportedModes = tool.supportedModes;
      definitions.push(definition);
    } catch { /* a schema zod cannot express as JSON Schema: leave the tool out */ }
  }
  return definitions;
}

// discuss_model_with_seldon -> createDiscussModelWithSeldonTool, as the builtin index names them.
function factoryName(toolName) {
  const special = { create_visualization: 'createVisualizationTool' };
  if (special[toolName]) return special[toolName];
  return 'create' + toolName.split('_').map(w => w[0].toUpperCase() + w.slice(1)).join('') + 'Tool';
}

export function loadClientConfig() {
  return JSON.parse(readFileSync(join(HERE, 'client.config.json'), 'utf8'));
}

/**
 * The manifest object. serial must only ever grow (the client rejects an older one, so an old manifest
 * cannot be replayed to re-enable a switched-off agent); the build time in seconds does that.
 */
export function buildManifest({ registry, personas, config, engineBriefs = {}, toolDefinitions = [], now = new Date() }) {
  const { agents } = buildAgents(registry, config.agentOverrides, config.enabledAgents,
                                 { installable: config.installable, runtimes: config.runtimes });
  return {
    // The envelope: the same in every protocol, forever, so any client can read it.
    protocol: 1,
    serial: Math.floor(now.getTime() / 1000),
    issuedAt: now.toISOString().replace(/\.\d{3}Z$/, 'Z'),
    compatibility: buildCompatibility(config.compatibility),
    // The body (protocol 1).
    agents,
    personas,
    defaultPersona: config.defaultPersona || 'socrates',
    instructions: config.instructions || '',
    // For the client's stand-ins for sd-ai's tools: their definitions, and the engine briefs they hand
    // the user's assistant.
    standInTools: toolDefinitions,
    engineBriefs,
    tools: config.tools || {},
    permissions: config.permissions || { default: 'ask', autoAllow: [] },
    configOptions: config.configOptions || {},
    flags: config.flags || {},
    // What a client checks the user's computer for, and may install for them (clients that predate it ignore it).
    hostRuntimes: buildHostRuntimes(config.hostRuntimes, config.runtimes),
  };
}

/**
 * How the server cuts clients off: a client speaking a protocol below minProtocol, or a build of a
 * client older than minClientVersions[client id], offers none of the user's assistants and shows
 * message (and url). Clients read this whatever protocol the body is in.
 */
export function buildCompatibility(compatibility = {}) {
  const minProtocol = Number.isInteger(compatibility.minProtocol) && compatibility.minProtocol > 0 ? compatibility.minProtocol : 1;
  const minClientVersions = {};
  for (const [client, version] of Object.entries(compatibility.minClientVersions || {})) {
    if (typeof version !== 'string' || !/^\d+(\.\d+)*$/.test(version))
      throw new Error(`compatibility.minClientVersions.${client}: "${version}" is not a dotted version number`);
    minClientVersions[client] = version;
  }
  return { minProtocol, minClientVersions, message: compatibility.message || '', url: compatibility.url || '' };
}

/** A builder per protocol this server still serves. */
export const BUILDERS = { 1: buildManifest };

/**
 * The protocol to answer a request in. A client that does not say speaks protocol 1 (the first
 * clients). One the server has cut off gets the newest manifest: its envelope tells the client so.
 * Otherwise the newest protocol the server builds that the client speaks.
 */
export function protocolFor(requested, minProtocol = 1, built = Object.keys(BUILDERS).map(Number)) {
  const newest = Math.max(...built);
  const asked = /^\d+$/.test(String(requested ?? '')) ? Number(requested) : 1;
  if (asked < minProtocol) return newest;
  const spoken = built.filter(p => p <= asked);
  return spoken.length ? Math.max(...spoken) : newest;
}

/** The exact bytes that are served. */
export function serializeManifest(manifest) {
  return Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8');
}
