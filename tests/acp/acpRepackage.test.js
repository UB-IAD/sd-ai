import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'fs';
import { execFileSync } from 'child_process';
import { createHash } from 'crypto';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  zipSingleFile, repackageBareDownloads, repackaged, repackagedFile, bareDownloads, archiveHostFor, forgetRepackaged, ARCHIVE_ORIGIN_HOST,
} from '../../acp/repackage.js';
import { buildAgents } from '../../acp/buildManifest.js';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');

describe('ACP repackaging of bare program downloads', () => {
  let dir;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'acp-repackage-test-'));
    process.env.ACP_ARCHIVE_DIR = dir;
    forgetRepackaged();
  });
  afterEach(() => {
    delete process.env.ACP_ARCHIVE_DIR;
    forgetRepackaged();
    rmSync(dir, { recursive: true, force: true });
  });

  test('a one-file zip: the same bytes every time, and unzip reads it back', async () => {
    const program = join(dir, 'program');
    const content = Buffer.concat([Buffer.from('MZ fake program '), Buffer.alloc(200000, 7)]);
    writeFileSync(program, content);
    await zipSingleFile(program, 'cli_windows_x64.exe', join(dir, 'a.zip'));
    await zipSingleFile(program, 'cli_windows_x64.exe', join(dir, 'b.zip'));
    expect(sha(readFileSync(join(dir, 'a.zip')))).toBe(sha(readFileSync(join(dir, 'b.zip'))));
    let unzip = true;
    try { execFileSync('unzip', ['-v'], { stdio: 'ignore' }); } catch { unzip = false; }
    if (unzip) {
      execFileSync('unzip', ['-tq', join(dir, 'a.zip')]);
      expect(execFileSync('unzip', ['-p', join(dir, 'a.zip'), 'cli_windows_x64.exe'], { maxBuffer: 1 << 24 }).equals(content)).toBe(true);
    }
  });

  test('an opted-in agent: its .exe checked, zipped, and offered from this server with the registry release', async () => {
    const exe = Buffer.from('the windows program');
    const agy = { id: 'agy', name: 'Agy', version: '2.0.0', distribution: { binary: {
      'darwin-aarch64': { archive: 'https://new.test/mac.tar.gz', cmd: './agy', args: ['acp'], sha256: 'a'.repeat(64) },
      'windows-x86_64': { archive: 'https://new.test/cli_windows_x64.exe', cmd: './cli_windows_x64.exe', args: ['acp'], sha256: sha(exe) },
    } } };
    const fallbackArchives = { 'windows-x86_64': { version: '1.5.2', archive: 'https://old.test/win.zip', sha256: 'c'.repeat(64), cmd: './old.exe', args: [] } };
    // Not opted in: nothing to make.
    expect(bareDownloads([agy], { agy: {} })).toEqual([]);
    const installable = { agy: { repackageBareDownloads: true, fallbackArchives } };
    expect(bareDownloads([agy], installable).map(w => w.url)).toEqual(['https://new.test/cli_windows_x64.exe']);

    // Until the zip is ready, the fallback.
    let entry = buildAgents([agy], {}, undefined, { installable }).agents[0];
    expect(entry.install.steps[0].archives['windows-x86_64'].url).toBe('https://old.test/win.zip');

    // A download that is not the program the registry describes is refused.
    const wrong = async (url, file) => writeFileSync(file, 'something else');
    expect(await repackageBareDownloads([agy], installable, { download: wrong })).toBe(0);
    expect(repackaged('https://new.test/cli_windows_x64.exe')).toBeUndefined();

    const fetched = [];
    const download = async (url, file) => { fetched.push(url); writeFileSync(file, exe); };
    expect(await repackageBareDownloads([agy], installable, { download })).toBe(1);
    expect(fetched).toEqual(['https://new.test/cli_windows_x64.exe']);
    const zip = repackaged('https://new.test/cli_windows_x64.exe');
    expect(repackagedFile(sha(exe), 'cli_windows_x64.exe.zip')).toBe(zip.file);
    expect(repackagedFile(sha(exe), 'other.zip')).toBeNull();
    expect(bareDownloads([agy], installable)).toEqual([]);

    entry = buildAgents([agy], {}, undefined, { installable }).agents[0];
    expect(entry.commandByPlatform).toEqual({ windows: 'cli_windows_x64' });
    expect(entry.argsByPlatform).toBeUndefined();
    const step = entry.install.steps[0];
    expect(step.archives['windows-x86_64']).toEqual({
      url: `https://${ARCHIVE_ORIGIN_HOST}/api/v1/acp/archives/${sha(exe)}/cli_windows_x64.exe.zip`, sha256: zip.sha256, bin: '' });
    expect(step.byPlatform).toEqual({ windows: { label: `Agy 2.0.0 (from ${ARCHIVE_ORIGIN_HOST})` } });

    // A restart finds the zip already made: same sha256, nothing downloaded.
    forgetRepackaged();
    expect(await repackageBareDownloads([agy], installable, { download })).toBe(1);
    expect(fetched).toHaveLength(1);
    expect(repackaged('https://new.test/cli_windows_x64.exe').sha256).toBe(zip.sha256);
  });

  test('archives are named for the host the client asked, only when it is isee\'s over HTTPS', () => {
    expect(archiveHostFor({ secure: true, host: 'ai.iseesystems.com' })).toBe('ai.iseesystems.com');
    expect(archiveHostFor({ secure: true, host: 'b-ai.iseesystems.com' })).toBe('b-ai.iseesystems.com');
    expect(archiveHostFor({ secure: false, host: 'b-ai.iseesystems.com' })).toBe('ai.iseesystems.com');
    expect(archiveHostFor({ secure: true, host: 'evil.test' })).toBe('ai.iseesystems.com');
    expect(archiveHostFor({ secure: true, host: 'iseesystems.com.evil.test' })).toBe('ai.iseesystems.com');
  });
});
