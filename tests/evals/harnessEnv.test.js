import { describe, test, expect } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

describe("the harness's own environment", () => {
    test('TOKEN_REPORTER_URL is removed, so the harness never reports its own LLM calls to its cost listener', async () => {
        process.env.TOKEN_REPORTER_URL = 'http://127.0.0.1:9/';
        await import('../../evals/harnessEnv.js');
        expect(process.env.TOKEN_REPORTER_URL).toBeUndefined();
    });

    test("it is run.js's first import, ahead of config.js, which reads the variable once on import", () => {
        const run = fs.readFileSync(path.join(ROOT, 'evals/run.js'), 'utf8');
        const firstImport = run.split('\n').find((line) => /^\s*import\b/.test(line));
        expect(firstImport).toMatch(/^import "\.\/harnessEnv\.js";/);
        // And removed again after .env is loaded, so a launched app does not inherit it.
        const afterDotenv = run.slice(run.indexOf('import "dotenv/config"'));
        expect(afterDotenv).toMatch(/delete process\.env\.TOKEN_REPORTER_URL/);
    });
});
