import { describe, test, expect } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { simTest } from './simTest.js';
import SDJsonToXMILE from '../../utilities/SDJsonToXMILE.js';
import PySDSimulator from '../../evals/utilities/simulator/PySDSimulator.js';
import { CONFORMANCE_SFD_MODEL } from '../../evals/protocol/conformance.js';

// The protocol's model format: evals/protocol/sd-json.schema.json, validated with zod's JSON Schema
// reader (zod is already a dependency), and the worked example in SPEC.md held to it.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const schema = JSON.parse(fs.readFileSync(path.join(ROOT, 'evals/protocol/sd-json.schema.json'), 'utf8'));
const validator = z.fromJSONSchema(schema);
const valid = (model) => validator.safeParse(model).success;

/** The worked example: the one JSON block under "### Example" in SPEC.md. */
const specExample = () => {
    const spec = fs.readFileSync(path.join(ROOT, 'evals/protocol/SPEC.md'), 'utf8');
    const section = spec.slice(spec.indexOf('### Example'));
    return JSON.parse(section.match(/```json\n([\s\S]*?)\n```/)[1]);
};

describe('the sd-json schema', () => {
    test("SPEC.md's worked example is valid sd-json, with a stock, flows, a lookup, a module and a ghost", () => {
        const example = specExample();
        expect(valid(example)).toBe(true);
        expect(example.variables.some((v) => v.type === 'stock')).toBe(true);
        expect(example.variables.some((v) => v.type === 'flow')).toBe(true);
        expect(example.variables.some((v) => v.graphicalFunction)).toBe(true);
        expect(example.modules).toEqual([{ name: 'herd', parentModule: '' }]);
        expect(example.variables.some((v) => v.crossLevelGhostOf)).toBe(true);
    });

    test("conformance.js's starting model is valid sd-json", () => {
        expect(valid(CONFORMANCE_SFD_MODEL)).toBe(true);
    });

    test('a causal loop diagram needs only names and links', () => {
        expect(valid({ variables: [{ name: 'a' }, { name: 'b' }], relationships: [{ from: 'a', to: 'b', polarity: '+' }] })).toBe(true);
    });

    test('rejects what the graders cannot read', () => {
        expect(valid({ relationships: [] })).toBe(false);
        expect(valid({ variables: [{ name: 'a', type: 'auxiliary' }] })).toBe(false);
        expect(valid({ variables: [{ type: 'stock' }] })).toBe(false);
        expect(valid({ variables: [], relationships: [{ from: 'a', to: 'b', polarity: 'positive' }] })).toBe(false);
        expect(valid({ variables: [{ name: 'g', graphicalFunction: { points: [{ x: '0', y: 1 }] } }] })).toBe(false);
        expect(valid({ variables: [], specs: { dt: 0 } })).toBe(false);
        expect(valid({ variables: [], specs: { integrationMethod: 'Midpoint' } })).toBe(false);
    });

    test('allows fields it does not list', () => {
        expect(valid({ variables: [{ name: 'a', type: 'variable', equation: '1', subType: 'none' }], notes: 'x' })).toBe(true);
    });

    test('the example converts to XMILE the way the graders convert models', () => {
        const xmile = SDJsonToXMILE(specExample(), {});
        expect(xmile).toMatch(/<module name="herd">/);
        expect(xmile).toMatch(/<xpts>0,1000,2000<\/xpts>/);
    });

    simTest('the example simulates', async () => {
        const run = await new PySDSimulator(SDJsonToXMILE(specExample(), {}), 'python3').simulate(['grass', 'herd.cattle']);
        expect(run.grass[0]).toBe(1000);
        expect(run['herd.cattle'].at(-1)).toBeGreaterThan(50);
    }, 120000);
});
