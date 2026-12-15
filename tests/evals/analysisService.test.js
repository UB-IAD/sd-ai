import { describe, test, expect, beforeAll, afterAll, jest } from '@jest/globals';
import { simTest } from './simTest.js';
import { startAnalysisService, ANALYSIS_TOOLS, mergeServedCalls } from '../../evals/protocol/analysisService.js';
import { MAX_BODY_BYTES } from '../../evals/protocol/readBody.js';
import { cases } from '../../evals/categories/equilibriumData/models.js';

const reservoir = cases['Reservoir'].model;
const call = async (url, body) => {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
};

describe('the analysis service', () => {
    jest.setTimeout(600000);
    let service;
    beforeAll(async () => { service = await startAnalysisService(); });
    afterAll(() => service.stop());

    test('offers the same tools sd-ai\'s bridge gives its agent, without the bridge-only fields', () => {
        expect(ANALYSIS_TOOLS.map((t) => t.name)).toEqual(['run_scenario', 'run_sensitivity', 'load_calibration_data', 'run_calibration', 'run_optimization']);
        for (const t of ANALYSIS_TOOLS) expect(Object.keys(t).sort()).toEqual(['description', 'inputSchema', 'name']);
    });

    test('answers only a session a running test registered, and only its tools', async () => {
        expect((await call(service.url, { session: 'nobody', tool: 'run_scenario', arguments: {}, model: reservoir })).status).toBe(404);
        service.register('s1', null);
        expect((await call(service.url, { session: 's1', tool: 'rm_rf', arguments: {}, model: reservoir })).status).toBe(400);
        service.unregister('s1');
        expect((await call(service.url, { session: 's1', tool: 'run_scenario', arguments: {}, model: reservoir })).status).toBe(404);
    });

    test('gives a session its own calibration data', async () => {
        const data = { series: { level: [{ time: 0, value: 1 }] } };
        service.register('s2', data);
        const { body } = await call(service.url, { session: 's2', tool: 'load_calibration_data', arguments: {}, model: reservoir });
        expect(body.result).toEqual(data);
        service.unregister('s2');
    });

    test('a tool error comes back as the result, not a failure', async () => {
        service.register('s3', null);
        const { status, body } = await call(service.url, { session: 's3', tool: 'run_scenario', arguments: { overrides: { nothing: 1 }, outputs: [] }, model: reservoir });
        expect(status).toBe(200);
        expect(body.result.error).toMatch(/Not in the model/);
        service.unregister('s3');
    });

    test('records the calls it served per session, for the harness to add to the tool log', async () => {
        const data = { series: { level: [{ time: 0, value: 1 }] } };
        service.register('s5', data);
        service.register('s6', null);
        await call(service.url, { session: 's5', tool: 'load_calibration_data', arguments: {}, model: reservoir });
        await call(service.url, { session: 's6', tool: 'load_calibration_data', arguments: {}, model: reservoir });
        await call(service.url, { session: 's5', tool: 'rm_rf', arguments: {}, model: reservoir });
        expect(service.takeServed('s5')).toEqual([{ toolName: 'load_calibration_data', arguments: {}, isError: false }]);
        expect(service.takeServed('s5')).toEqual([]);
        expect(service.takeServed('s6')).toEqual([{ toolName: 'load_calibration_data', arguments: {}, isError: true }]);
        service.unregister('s5');
        service.unregister('s6');
        expect(service.takeServed('s5')).toEqual([]);
    });

    test('refuses a body over the size cap', async () => {
        const res = await fetch(service.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: 'x'.repeat(MAX_BODY_BYTES + 1) });
        expect(res.status).toBe(413);
    });

    simTest('runs a what-if on the model the app sends', async () => {
        service.register('s4', null);
        const { body } = await call(service.url, { session: 's4', tool: 'run_scenario', arguments: { overrides: { 'inflow rate': 0 }, outputs: ['Water in Reservoir'] }, model: reservoir });
        expect(body.result.outputs['Water in Reservoir'].at(-1)).toBeLessThan(5);
        service.unregister('s4');
    });
});

describe('merging the served calls into a turn', () => {
    const served = [
        { toolName: 'run_scenario', arguments: { overrides: { a: 1 }, outputs: ['x'] }, isError: false },
        { toolName: 'load_calibration_data', arguments: {}, isError: false }
    ];

    test('an app that reports nothing gets the served calls', () => {
        expect(mergeServedCalls(undefined, served)).toEqual(served);
    });

    test('nothing served leaves the turn as the app reported it', () => {
        expect(mergeServedCalls(undefined, [])).toBeUndefined();
        const reported = [{ toolName: 'update_model' }];
        expect(mergeServedCalls(reported, [])).toBe(reported);
    });

    test('a call the app reported is not counted twice, whatever its prefix or key order', () => {
        const reported = [
            { toolName: 'update_model', arguments: {} },
            { toolName: 'mcp__app__run_scenario', arguments: { outputs: ['x'], overrides: { a: 1 } } }
        ];
        expect(mergeServedCalls(reported, served).map((c) => c.toolName)).toEqual(['update_model', 'mcp__app__run_scenario', 'load_calibration_data']);
    });

    test('an app that reshaped the arguments it reports still counts once per call', () => {
        const reported = [{ toolName: 'run_scenario', arguments: { scenario: 'a=1' } }];
        expect(mergeServedCalls(reported, [served[0], served[0]]).map((c) => c.toolName)).toEqual(['run_scenario', 'run_scenario']);
    });
});
