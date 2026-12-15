import { describe, test, expect } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The evals reach every system under test through the app protocol (evals/protocol/SPEC.md), so
// one day they can leave this repo. Everything under evals/ except evals/bridges/ (sd-ai's own
// side of the protocol) may import only from evals/, from packages, or from the short list of
// library files below, which is exactly what an extraction must bring along.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const EVALS = path.join(ROOT, 'evals');
const ALLOWED_OUTSIDE = [
    'utilities/LLMWrapper.js',
    'utilities/costAccounting.js',
    'utilities/SDJsonToXMILE.js',
    'utilities/utils.js',
    'utilities/logger.js',
    'third-party/PySD-simulator'
].map((p) => path.join(ROOT, p));

const sourceFiles = function(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (full === path.join(EVALS, 'bridges') || entry.name === 'node_modules' || entry.name === 'results') return [];
            return sourceFiles(full);
        }
        return /\.(m?js)$/.test(entry.name) ? [full] : [];
    });
};

// Static `from '...'`, side-effect `import '...'` and dynamic `import('...')` with a literal start.
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)[`'"]([^`'"$]+)/gm;

describe('evals are decoupled from sd-ai', () => {
    test('nothing outside evals/bridges imports sd-ai engines, agents or other internals', () => {
        const violations = [];
        for (const file of sourceFiles(EVALS)) {
            const text = fs.readFileSync(file, 'utf8');
            for (const [, specifier] of text.matchAll(SPECIFIER)) {
                if (!specifier.startsWith('.')) continue; // a package
                const resolved = path.resolve(path.dirname(file), specifier);
                if (resolved.startsWith(EVALS + path.sep) || resolved === EVALS) continue;
                if (ALLOWED_OUTSIDE.some((allowed) => resolved === allowed || resolved.startsWith(allowed + path.sep))) continue;
                violations.push(`${path.relative(ROOT, file)} imports ${specifier}`);
            }
        }
        expect(violations).toEqual([]);
    });
});
