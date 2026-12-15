/**
 * Start the systems under test that an experiment launches itself.
 *
 * An engine config may carry a `launch` command. The harness runs it before the config's tests and
 * stops it when the run ends. `{port}` in the command (and in `url`) is replaced by a free local
 * port; a config with `launch` and no `url` is reached at http://127.0.0.1:{port}. The command runs
 * from the folder that holds evals/. A config with
 * neither is a mistake; a config with only `url` points at an app someone started by hand.
 *
 * Output from a launched process goes to a log file, never the console: an eval run keeps its
 * console for the progress bar and the result tables.
 *
 * @module evals/protocol/launch
 */

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Launch commands run from the folder that holds evals/ (the repository root today), wherever the
// harness itself was started from.
const LAUNCH_CWD = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * A free TCP port on the loopback interface.
 * @returns {Promise<number>}
 */
export function freePort() {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.unref();
        server.on('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const { port } = server.address();
            server.close(() => resolve(port));
        });
    });
}

/**
 * Wait until something accepts connections at host:port.
 * @param {string} host
 * @param {number} port
 * @param {number} timeoutMs
 * @param {function(): (string|null)} exited Returns why the process died, or null while it runs
 * @returns {Promise<void>}
 */
function waitForPort(host, port, timeoutMs, exited) {
    const deadline = Date.now() + timeoutMs;
    return new Promise((resolve, reject) => {
        const attempt = () => {
            const died = exited();
            if (died) return reject(new Error(died));
            const socket = net.connect({ host, port });
            socket.once('connect', () => { socket.destroy(); resolve(); });
            socket.once('error', () => {
                socket.destroy();
                if (Date.now() > deadline) return reject(new Error(`Nothing listening on ${host}:${port} after ${Math.round(timeoutMs / 1000)}s`));
                setTimeout(attempt, 250);
            });
        };
        attempt();
    });
}

/**
 * The URL a config's app is reached at, starting it first when the config says how.
 *
 * @param {string} configName Engine config name, for the log file and messages
 * @param {Object} engineConfig The engine config ({url?, launch?, launchTimeoutMs?})
 * @param {string} logPrefix Prefix for the launched process's log file
 * @returns {Promise<{url: string, stop: function(): void, exited: function(): boolean, exitReason?: function(): (string|null)}>}
 *   `exited()` is true once a launched app has gone (always false for one the harness did not
 *   launch); `exitReason()` (launched apps only) says why, or null while it runs
 */
export async function startApp(configName, engineConfig, logPrefix) {
    const { launch } = engineConfig;
    if (!launch) {
        if (!engineConfig.url) throw new Error(`Engine config "${configName}" has neither "url" nor "launch"`);
        return { url: engineConfig.url, stop: () => {}, exited: () => false };
    }

    const port = await freePort();
    const command = launch.replaceAll('{port}', String(port));
    const url = (engineConfig.url || 'http://127.0.0.1:{port}').replaceAll('{port}', String(port));
    const logFile = `${logPrefix}_${configName}_app.log`;
    const log = fs.openSync(logFile, 'a');

    // Its own process group, so stopping it also stops whatever it started.
    const child = spawn(command, { shell: true, detached: process.platform !== 'win32', stdio: ['ignore', log, log], env: process.env, cwd: LAUNCH_CWD });
    // The child has its own copy of the log descriptor.
    fs.closeSync(log);
    // A launched app is a server that never exits on its own. Unreferenced, it does not keep the
    // harness alive once the run is over, so the harness's exit handler can stop it.
    child.unref();
    let ready = false;
    let exitReason = null;
    child.on('exit', (code, signal) => {
        exitReason = ready
            ? `"${configName}" app exited (${signal || code}); see ${logFile}`
            : `"${configName}" app exited (${signal || code}) before it was ready; see ${logFile}`;
    });
    child.on('error', (err) => { exitReason = `"${configName}" app failed to start: ${err.message}`; });

    const stop = () => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        try {
            // The command runs through a shell, so the app is the shell's child: stop the whole tree.
            if (process.platform === 'win32') spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore', windowsHide: true });
            else process.kill(-child.pid, 'SIGTERM');
        } catch {
            // already gone
        }
    };

    const { hostname } = new URL(url);
    try {
        await waitForPort(hostname, port, engineConfig.launchTimeoutMs ?? 120_000, () => exitReason);
    } catch (err) {
        stop();
        throw err;
    }
    ready = true;
    return {
        url,
        stop,
        exited: () => child.exitCode !== null || child.signalCode !== null,
        exitReason: () => exitReason,
    };
}

/**
 * Start a launched app again if it has exited, at most `max` times over the run.
 *
 * In a parallel run every test in flight when the app crashes fails at once, and each asks for a
 * relaunch. They all share one: a request that arrives while a relaunch is under way waits for it,
 * and one that arrives after it finds the new app running. So one crash is one restart.
 *
 * @param {{app: {exited: function(): boolean}, restarts: number, relaunching: (Promise|null)}|undefined} launched
 *   What the harness knows of a config's launched app; updated in place. Undefined for an app the
 *   harness did not launch, which is never restarted.
 * @param {number} max The most restarts allowed
 * @param {function(number): Promise<void>} restart Starts the app again (given which restart this
 *   is) and records it on `launched`; must not throw
 * @returns {Promise<boolean>} True when this call started the app again
 */
export async function relaunchIfExited(launched, max, restart) {
    if (!launched) return false;
    if (launched.relaunching) {
        await launched.relaunching;
        return false;
    }
    if (!launched.app.exited() || launched.restarts >= max) return false;
    // Counted and recorded before the first await, so a concurrent caller sees it.
    launched.restarts += 1;
    launched.relaunching = Promise.resolve(restart(launched.restarts)).finally(() => { launched.relaunching = null; });
    await launched.relaunching;
    return true;
}
