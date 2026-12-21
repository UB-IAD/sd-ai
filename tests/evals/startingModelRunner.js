/**
 * Runs an abmErrorFixing starting model, in its own language, for a list of runs, in one process:
 * what an app that opens the format would do when asked for those runs. Test code only.
 */
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const PY = "import json,sys,runpy; ns=runpy.run_path(sys.argv[1]); reqs=json.load(sys.stdin); json.dump([ns['run'](r['seed'],r['stopTime'],r['reportInterval'],r['parameters'],r['individuals']) for r in reqs], sys.stdout)";
const R = 'suppressMessages(library(jsonlite)); source(commandArgs(trailingOnly=TRUE)[1]); reqs <- fromJSON(file("stdin"), simplifyVector=FALSE); out <- lapply(reqs, function(r) run_model(r$seed, r$stopTime, r$reportInterval, r$parameters, isTRUE(r$individuals))); cat(toJSON(out, auto_unbox=TRUE, digits=NA))';

/**
 * @param {string} format 'python' or 'r'
 * @param {string} source The model's source
 * @param {Array<Object>} requests Runs: {seed, stopTime, reportInterval, parameters, individuals}
 * @returns {Promise<Array<{outputs: Object, individuals?: Array<Object>}>>}
 */
export const runStarting = function(format, source, requests) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abm-start-'));
    const file = path.join(dir, format === 'python' ? 'model.py' : 'model.R');
    fs.writeFileSync(file, source);
    const [cmd, args] = format === 'python' ? ['python3', ['-I', '-c', PY, file]] : ['Rscript', ['-e', R, file]];
    return new Promise((resolve, reject) => {
        const child = spawn(cmd, args);
        let out = '';
        let err = '';
        child.stdout.on('data', (d) => { out += d; });
        child.stderr.on('data', (d) => { err += d; });
        child.on('error', reject);
        child.on('close', (code) => {
            fs.rmSync(dir, { recursive: true, force: true });
            if (code !== 0) return reject(new Error(`${format} model exited ${code}: ${err.slice(0, 800)}`));
            resolve(JSON.parse(out));
        });
        child.stdin.end(JSON.stringify(requests));
    });
};
