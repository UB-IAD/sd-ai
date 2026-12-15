import { describe, test, expect, beforeAll, afterAll } from '@jest/globals';
import { startCostListener, addCosts } from '../../evals/protocol/costListener.js';
import { MAX_BODY_BYTES } from '../../evals/protocol/readBody.js';
import TokenUsageReporter, { Provider } from '../../utilities/TokenUsageReporter.js';

const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

describe('the cost listener', () => {
    let listener;
    beforeAll(async () => { listener = await startCostListener(0); });
    afterAll(() => listener.stop());

    test('a turn is charged the calls reported after its mark, priced and unpriced apart', async () => {
        await post(listener.url, { provider: 'anthropic', model: 'before', cost: 5 });
        const since = listener.mark();
        await post(listener.url, { provider: 'anthropic', model: 'claude-x', cost: 0.25 });
        await post(listener.url, { provider: 'anthropic', model: 'claude-x', cost: 0.5 });
        await post(listener.url, { provider: 'openrouter', model: 'qwen', cost: null });
        const cost = await listener.take(since);
        expect(cost.total).toBeCloseTo(0.75);
        expect(cost.calls).toBe(3);
        expect(cost.unpricedCalls).toBe(1);
        expect(cost.byModel['anthropic/claude-x']).toEqual({ calls: 2, cost: 0.75, unpricedCalls: 0 });
        expect(cost.byModel['openrouter/qwen']).toEqual({ calls: 1, cost: 0, unpricedCalls: 1 });
        expect(cost.byModel['anthropic/before']).toBeUndefined();
    });

    test('a report over the size cap is refused and not counted', async () => {
        const since = listener.mark();
        const res = await fetch(listener.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ provider: 'p', model: 'm', cost: 1, pad: 'x'.repeat(MAX_BODY_BYTES) }) });
        expect(res.status).toBe(413);
        expect(listener.mark()).toBe(since);
    });

    test('a turn with no reported calls has no cost', async () => {
        expect(await listener.take(listener.mark())).toBeNull();
    });

    test('hears what sd-ai\'s own reporter posts', async () => {
        const since = listener.mark();
        await new TokenUsageReporter(listener.url, 'eval-client').report({
            provider: Provider.ANTHROPIC,
            model: 'claude-sonnet-4-6',
            usage: { input_tokens: 1000, output_tokens: 100 },
            clientKey: false,
            source: 'merlin',
        });
        const cost = await listener.take(since);
        expect(cost.calls).toBe(1);
        expect(cost.unpricedCalls).toBe(0);
        expect(cost.total).toBeGreaterThan(0);
        expect(Object.keys(cost.byModel)).toEqual(['anthropic/claude-sonnet-4-6']);
    });
});

describe('adding costs', () => {
    test('the app\'s own cost and the service\'s add up; nothing and nothing is nothing', () => {
        expect(addCosts(null, null)).toBeNull();
        const app = { total: 1, calls: 1, byModel: { 'claude/opus': { calls: 1, cost: 1, unpricedCalls: 0 } } };
        expect(addCosts(app, null)).toBe(app);
        const both = addCosts(app, { total: 0.5, calls: 2, unpricedCalls: 1, byModel: { 'anthropic/x': { calls: 2, cost: 0.5, unpricedCalls: 1 } } });
        expect(both.total).toBeCloseTo(1.5);
        expect(both.calls).toBe(3);
        expect(both.unpricedCalls).toBe(1);
        expect(Object.keys(both.byModel).sort()).toEqual(['anthropic/x', 'claude/opus']);
    });
});
