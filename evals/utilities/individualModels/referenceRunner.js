/**
 * Runs the harness's own reference models (reference/*.py), which stand for the correct answer of
 * every individual-based scenario and for the formulation errors the categories plant or test for.
 *
 * This is harness code, run in the harness's Python: no candidate model is ever run here. Candidate
 * models are run by the app that built them, through the protocol's `/run` (see runPlan.js).
 *
 * Answers are cached on disk in evals/.simcache/individual, keyed on the request and the references'
 * source, so a change to a reference misses the cache. SDAI_SIM_CACHE=off bypasses it.
 *
 * @module utilities/individualModels/referenceRunner
 */

import { spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const REFERENCE_DIR = path.join(here, 'reference');
const CACHE_DIR = path.join(here, '../../.simcache/individual');
const RUN_TIMEOUT_MS = 10 * 60 * 1000;

let sourceHash = null;
const sources = function() {
    if (sourceHash === null) {
        const h = crypto.createHash('sha256');
        for (const f of fs.readdirSync(REFERENCE_DIR).filter((f) => f.endsWith('.py')).sort()) {
            h.update(f).update(fs.readFileSync(path.join(REFERENCE_DIR, f)));
        }
        sourceHash = h.digest('hex');
    }
    return sourceHash;
};

const cacheOn = () => process.env.SDAI_SIM_CACHE !== 'off';
const cacheFile = (key) => path.join(CACHE_DIR, key.slice(0, 2), `${key}.json`);

const spawnRun = function(job) {
    return new Promise((resolve, reject) => {
        const child = spawn('python3', ['-I', path.join(REFERENCE_DIR, 'run.py')]);
        let out = '';
        let err = '';
        const timer = setTimeout(() => child.kill('SIGKILL'), RUN_TIMEOUT_MS);
        child.stdout.on('data', (d) => { out += d; });
        child.stderr.on('data', (d) => { err += d; });
        child.on('error', (e) => { clearTimeout(timer); reject(e); });
        child.on('close', (code) => {
            clearTimeout(timer);
            if (code !== 0) {
                reject(new Error(`reference ${job.mechanic}/${job.variant} exited ${code}: ${err.slice(0, 500)}`));
                return;
            }
            try {
                resolve(JSON.parse(out).answers);
            } catch (e) {
                reject(new Error(`reference ${job.mechanic}/${job.variant} answered with bad JSON: ${e.message}`));
            }
        });
        child.stdin.on('error', () => {});
        child.stdin.end(JSON.stringify(job));
    });
};

/**
 * Run a reference model for a list of requests, in the generic names the reference uses.
 * @param {string} mechanic The reference model (a file in reference/, without .py)
 * @param {string} variant 'correct', or one of the model's planted formulation errors
 * @param {Array<{seed: number, stopTime: number, reportInterval: number, parameters: Object, individuals: boolean}>} requests
 * @returns {Promise<Array<{outputs: Object, individuals?: Array<Object>}>>} One answer per request
 */
export const runReference = async function(mechanic, variant, requests) {
    const job = { mechanic, variant, requests };
    const key = crypto.createHash('sha256').update(sources()).update('\0').update(JSON.stringify(job)).digest('hex');
    if (cacheOn()) {
        try {
            return JSON.parse(fs.readFileSync(cacheFile(key), 'utf8'));
        } catch {
            // not cached
        }
    }
    const answers = await spawnRun(job);
    if (cacheOn()) {
        try {
            const file = cacheFile(key);
            fs.mkdirSync(path.dirname(file), { recursive: true });
            const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
            fs.writeFileSync(tmp, JSON.stringify(answers));
            fs.renameSync(tmp, file);
        } catch {
            // the cache is only an optimization
        }
    }
    return answers;
};
