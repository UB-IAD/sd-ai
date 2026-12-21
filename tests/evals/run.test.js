import {
  BASELINE_TOKEN_USAGE,
  TOKENS_PER_MINUTE,
  REQUESTS_PER_MINUTE,
  applyDefaultLimits,
  withDefaultLaunch,
  loadCategoryTests,
  buildTestEntry,
  loadTestsForEngine,
  startingFormatFor,
  notApplicableTests,
  createEngineBackoff,
  unknownFilterNames,
  isTestLevelError,
  isDeclaredTestFailure,
  createConcurrencyLimit,
  addSpend,
  costRow,
} from '../../evals/runHelpers.js';

describe('Run Helpers', () => {
  describe('withDefaultLaunch', () => {
    it('launches an engine config that says nowhere through the sd-ai bridge', () => {
      expect(withDefaultLaunch({ engine: 'quantitative', additionalParameters: { underlyingModel: 'm' } })).toEqual({
        engine: 'quantitative',
        additionalParameters: { underlyingModel: 'm' },
        launch: 'node evals/bridges/sd-ai/server.js --port {port} --engine quantitative'
      });
    });

    it('leaves a config with its own launch command or url alone', () => {
      const launched = { engine: 'someApp', launch: 'some-app --port {port}' };
      const running = { engine: 'someApp', url: 'http://127.0.0.1:7777' };
      expect(withDefaultLaunch(launched)).toBe(launched);
      expect(withDefaultLaunch(running)).toBe(running);
    });

    it('leaves a config with no engine alone', () => {
      const config = { additionalParameters: {} };
      expect(withDefaultLaunch(config)).toBe(config);
    });
  });

  describe('applyDefaultLimits', () => {
    it('should apply all defaults when limits is missing', () => {
      const engineConfig = {};
      const result = applyDefaultLimits(engineConfig);

      expect(result.limits.tokensPerMinute).toBe(30000);
      expect(result.limits.requestsPerMinute).toBe(400);
      expect(result.limits.baselineTokenUsage).toBe(3000);
    });

    it('should apply all defaults when limits object exists but is empty', () => {
      const engineConfig = { limits: {} };
      const result = applyDefaultLimits(engineConfig);

      expect(result.limits.tokensPerMinute).toBe(30000);
      expect(result.limits.requestsPerMinute).toBe(400);
      expect(result.limits.baselineTokenUsage).toBe(3000);
    });

    it('should preserve specified values and fill in missing defaults', () => {
      const engineConfig = {
        limits: { tokensPerMinute: 50000 },
      };
      const result = applyDefaultLimits(engineConfig);

      expect(result.limits.tokensPerMinute).toBe(50000);
      expect(result.limits.requestsPerMinute).toBe(400);
      expect(result.limits.baselineTokenUsage).toBe(3000);
    });

    it('should not overwrite any specified limits', () => {
      const engineConfig = {
        limits: {
          tokensPerMinute: 25000,
          requestsPerMinute: 200,
          baselineTokenUsage: 5000,
        },
      };
      const result = applyDefaultLimits(engineConfig);

      expect(result.limits.tokensPerMinute).toBe(25000);
      expect(result.limits.requestsPerMinute).toBe(200);
      expect(result.limits.baselineTokenUsage).toBe(5000);
    });

    it('should preserve non-limits properties on the config', () => {
      const engineConfig = {
        engine: 'myEngine',
        additionalParameters: { underlyingModel: 'gpt-5.2' },
      };
      const result = applyDefaultLimits(engineConfig);

      expect(result.engine).toBe('myEngine');
      expect(result.additionalParameters).toEqual({ underlyingModel: 'gpt-5.2' });
      expect(result.limits.tokensPerMinute).toBe(30000);
    });

    it('should not mutate the input engineConfig', () => {
      const engineConfig = {
        engine: 'myEngine',
        limits: { tokensPerMinute: 50000 },
      };
      const snapshot = structuredClone(engineConfig);

      applyDefaultLimits(engineConfig);

      expect(engineConfig).toEqual(snapshot);
    });
  });

  describe('loadCategoryTests', () => {
    it('should return all groups when filter is true', () => {
      const groups = {
        groupA: ['test1', 'test2'],
        groupB: ['test3', 'test4'],
        groupC: ['test5'],
      };

      const result = loadCategoryTests(groups, true);

      expect(result).toBe(groups);
    });

    it('should return empty object when filter is false', () => {
      const groups = {
        groupA: ['test1', 'test2'],
        groupB: ['test3', 'test4'],
      };

      const result = loadCategoryTests(groups, false);

      expect(result).toEqual({});
    });

    it('should select named tests within groups from an object filter', () => {
      const groups = {
        groupA: [{ name: 'a1' }, { name: 'a2' }],
        groupB: [{ name: 'b1' }],
        groupC: [{ name: 'c1' }],
      };

      const result = loadCategoryTests(groups, { groupA: ['a2'], groupB: true, groupC: false });

      expect(result).toEqual({ groupA: [{ name: 'a2' }], groupB: [{ name: 'b1' }] });
    });

    it('should filter groups by array list of group names', () => {
      const groups = {
        groupA: ['test1', 'test2'],
        groupB: ['test3', 'test4'],
        groupC: ['test5'],
      };

      const result = loadCategoryTests(groups, ['groupA', 'groupC']);

      expect(result).toEqual({
        groupA: ['test1', 'test2'],
        groupC: ['test5'],
      });
    });

    it('should not include groups not in the filter array', () => {
      const groups = {
        groupA: ['test1'],
        groupB: ['test2'],
        groupC: ['test3'],
      };

      const result = loadCategoryTests(groups, ['groupA']);

      expect(result).toEqual({
        groupA: ['test1'],
      });
    });

    it('should not error if filter array contains nonexistent group names', () => {
      const groups = {
        groupA: ['test1'],
        groupB: ['test2'],
      };

      const result = loadCategoryTests(groups, ['groupA', 'groupNonexistent']);

      expect(result).toEqual({
        groupA: ['test1'],
      });
    });
  });

  describe('buildTestEntry', () => {
    it('should build test entry with all required fields', () => {
      const test = { name: 'test1', prompt: 'prompt text' };
      const engineConfig = { engine: 'gpt-4' };
      const engineConfigName = 'gpt4-config';
      const categoryName = 'translation';
      const groupName = 'groupA';

      const result = buildTestEntry(test, engineConfig, engineConfigName, categoryName, groupName);

      expect(result).toEqual({
        engineConfig,
        engineConfigName: 'gpt4-config',
        category: 'translation',
        group: 'groupA',
        testParams: test,
      });
    });

    it('should have exactly the expected keys', () => {
      const test = { name: 'test1' };
      const engineConfig = {};
      const result = buildTestEntry(test, engineConfig, 'config-name', 'category', 'group');

      const keys = Object.keys(result);
      expect(keys).toHaveLength(5);
      expect(keys).toEqual(['engineConfig', 'engineConfigName', 'category', 'group', 'testParams']);
    });
  });

  describe('loadTestsForEngine', () => {
    it('should flatten nested tests structure into array of test entries', () => {
      const allTests = {
        category1: {
          groupA: [
            { name: 'test1' },
            { name: 'test2' },
          ],
          groupB: [
            { name: 'test3' },
          ],
        },
        category2: {
          groupC: [
            { name: 'test4' },
            { name: 'test5' },
          ],
        },
      };
      const engineConfig = { engine: 'gpt-4' };
      const engineConfigName = 'gpt4-config';

      const result = loadTestsForEngine(allTests, engineConfig, engineConfigName);

      expect(result).toHaveLength(5);
      expect(result.every(entry => entry.engineConfigName === 'gpt4-config')).toBe(true);
      expect(result.every(entry => entry.engineConfig === engineConfig)).toBe(true);
    });

    it('should correctly map category, group, and testParams', () => {
      const allTests = {
        translation: {
          groupA: [
            { name: 'test1', prompt: 'translate this' },
          ],
        },
      };
      const engineConfig = { engine: 'claude' };

      const result = loadTestsForEngine(allTests, engineConfig, 'claude-config');

      expect(result[0].category).toBe('translation');
      expect(result[0].group).toBe('groupA');
      expect(result[0].testParams).toEqual({ name: 'test1', prompt: 'translate this' });
    });

    it('should return empty array for empty allTests', () => {
      const allTests = {};
      const engineConfig = { engine: 'gpt-4' };

      const result = loadTestsForEngine(allTests, engineConfig, 'gpt4-config');

      expect(result).toEqual([]);
    });

    it('should return empty array for categories with no groups', () => {
      const allTests = {
        category1: {},
        category2: {},
      };
      const engineConfig = { engine: 'gpt-4' };

      const result = loadTestsForEngine(allTests, engineConfig, 'gpt4-config');

      expect(result).toEqual([]);
    });

    it('should handle multiple categories and groups correctly', () => {
      const allTests = {
        category1: {
          groupA: [{ name: 'test1' }, { name: 'test2' }],
          groupB: [{ name: 'test3' }],
        },
        category2: {
          groupC: [{ name: 'test4' }],
          groupD: [{ name: 'test5' }, { name: 'test6' }],
        },
      };
      const engineConfig = { engine: 'gpt-4' };

      const result = loadTestsForEngine(allTests, engineConfig, 'config');

      expect(result).toHaveLength(6);

      const categories = new Set(result.map(e => e.category));
      expect(categories).toEqual(new Set(['category1', 'category2']));

      const groups = new Set(result.map(e => e.group));
      expect(groups).toEqual(new Set(['groupA', 'groupB', 'groupC', 'groupD']));
    });
  });

  describe('starting formats', () => {
    const withStart = { name: 'fix', additionalParameters: { startingModels: { python: [{ path: 'models/model.py', content: '' }], r: [{ path: 'models/model.R', content: '' }] } } };
    const pythonOnly = { name: 'fixPy', additionalParameters: { startingModels: { python: [{ path: 'models/model.py', content: '' }] } } };
    const plain = { name: 'build' };
    const allTests = { abmErrorFixing: { errorFixing: [withStart, pythonOnly] }, abmTranslation: { translation: [plain] } };

    test('a test with no starting model applies to every app', () => {
      expect(startingFormatFor(plain, {})).toBeUndefined();
    });

    test('the format sent is the first of the config\'s formats the test has', () => {
      expect(startingFormatFor(withStart, { startingFormats: ['r', 'python'] })).toBe('r');
      expect(startingFormatFor(pythonOnly, { startingFormats: ['r', 'python'] })).toBe('python');
    });

    test('a test in none of the config\'s formats is left out of its run, and named', () => {
      const config = { startingFormats: ['r'] };
      expect(startingFormatFor(pythonOnly, config)).toBeNull();
      expect(loadTestsForEngine(allTests, config, 'app').map((e) => e.testParams.name).sort()).toEqual(['build', 'fix']);
      expect(notApplicableTests(allTests, config)).toEqual(['abmErrorFixing / errorFixing / fixPy']);
      expect(notApplicableTests(allTests, {})).toEqual(['abmErrorFixing / errorFixing / fix', 'abmErrorFixing / errorFixing / fixPy']);
    });
  });

  describe('createEngineBackoff', () => {
    // Elapsed-time assertions use generous lower bounds and a wide upper bound: setTimeout
    // is allowed to fire late, so only "did it wait at all" and "did it wait roughly the
    // right amount" are meaningful.
    const elapsed = async (fn) => {
      const start = Date.now();
      await fn();
      return Date.now() - start;
    };

    it('should not wait when no hold is recorded', async () => {
      const backoff = createEngineBackoff();
      expect(await elapsed(() => backoff.wait('engine-a'))).toBeLessThan(20);
    });

    it('should wait out a hold', async () => {
      const backoff = createEngineBackoff();
      backoff.hold('engine-a', 80);
      expect(await elapsed(() => backoff.wait('engine-a'))).toBeGreaterThanOrEqual(70);
    });

    it('should hold every caller for the same engine config', async () => {
      const backoff = createEngineBackoff();
      backoff.hold('engine-a', 80);
      const waits = await Promise.all([
        elapsed(() => backoff.wait('engine-a')),
        elapsed(() => backoff.wait('engine-a')),
        elapsed(() => backoff.wait('engine-a')),
      ]);
      waits.forEach(w => expect(w).toBeGreaterThanOrEqual(70));
    });

    it('should not hold a different engine config', async () => {
      const backoff = createEngineBackoff();
      backoff.hold('engine-a', 200);
      expect(await elapsed(() => backoff.wait('engine-b'))).toBeLessThan(20);
    });

    it('should extend a hold rather than shorten it', async () => {
      const backoff = createEngineBackoff();
      backoff.hold('engine-a', 120);
      backoff.hold('engine-a', 20);
      expect(await elapsed(() => backoff.wait('engine-a'))).toBeGreaterThanOrEqual(100);
    });

    it('should keep waiting when a hold is extended mid-wait', async () => {
      const backoff = createEngineBackoff();
      backoff.hold('engine-a', 60);
      const waiting = elapsed(() => backoff.wait('engine-a'));
      // Pushes the deadline out while the first wait is already sleeping on the old one.
      setTimeout(() => backoff.hold('engine-a', 90), 30);
      expect(await waiting).toBeGreaterThanOrEqual(105);
    });

    it('should fall through once a hold has expired', async () => {
      const backoff = createEngineBackoff();
      backoff.hold('engine-a', 30);
      await backoff.wait('engine-a');
      expect(await elapsed(() => backoff.wait('engine-a'))).toBeLessThan(20);
    });
  });

  describe('unknownFilterNames', () => {
    const groups = { groupA: [{ name: 'a1' }, { name: 'a2' }], groupB: [{ name: 'b1' }] };

    it('names nothing for a whole-category filter', () => {
      expect(unknownFilterNames(groups, true)).toEqual([]);
      expect(unknownFilterNames(groups, false)).toEqual([]);
    });

    it('names the tests and groups an object filter asks for that do not exist', () => {
      expect(unknownFilterNames(groups, { groupA: ['a2', 'a3'], groupB: true, groupZ: true, groupY: false }))
        .toEqual(['groupA / a3', 'groupZ']);
    });

    it('names the groups an array filter asks for that do not exist', () => {
      expect(unknownFilterNames(groups, ['groupA', 'groupNonexistent'])).toEqual(['groupNonexistent']);
    });
  });

  describe('test-level errors', () => {
    const PREFIXES = ['SDCodeError'];

    it('an error the app scoped to the test is test-level and never retried', () => {
      const response = { err: 'could not read the model', errScope: 'test' };
      expect(isDeclaredTestFailure(response)).toBe(true);
      expect(isTestLevelError(response, PREFIXES)).toBe(true);
    });

    it('a known prefix is test-level but still retried; anything else stops the config', () => {
      expect(isDeclaredTestFailure({ err: 'SDCodeError: x' })).toBe(false);
      expect(isTestLevelError({ err: 'SDCodeError: x' }, PREFIXES)).toBe(true);
      expect(isTestLevelError({ err: 'HTTP 503 overloaded' }, PREFIXES)).toBe(false);
      expect(isDeclaredTestFailure({ err: 'x', errScope: 'all' })).toBe(false);
    });
  });

  describe('createConcurrencyLimit', () => {
    const track = () => {
      const state = { running: 0, peak: 0 };
      state.task = async () => {
        state.running += 1;
        state.peak = Math.max(state.peak, state.running);
        await new Promise((r) => setTimeout(r, 10));
        state.running -= 1;
        return 'done';
      };
      return state;
    };

    it('holds at most max tasks at once, and runs them all', async () => {
      const limit = createConcurrencyLimit(2);
      const state = track();
      const results = await Promise.all(Array.from({ length: 7 }, () => limit.run(state.task)));
      expect(results).toEqual(Array(7).fill('done'));
      expect(state.peak).toBe(2);
    });

    it('a single-session app gets one session at a time, even when a task fails', async () => {
      const limit = createConcurrencyLimit(1);
      const state = track();
      const failing = limit.run(async () => { throw new Error('boom'); });
      const rest = Array.from({ length: 3 }, () => limit.run(state.task));
      await expect(failing).rejects.toThrow('boom');
      await Promise.all(rest);
      expect(state.peak).toBe(1);
    });

    it('without a limit, everything runs at once', async () => {
      const state = track();
      const limit = createConcurrencyLimit(undefined);
      await Promise.all(Array.from({ length: 5 }, () => limit.run(state.task)));
      expect(state.peak).toBe(5);
    });

    it('refuses a limit that is not a positive integer', () => {
      expect(() => createConcurrencyLimit(0)).toThrow(/maxConcurrentSessions/);
      expect(() => createConcurrencyLimit(1.5)).toThrow(/maxConcurrentSessions/);
    });
  });

  describe('cost rows', () => {
    const empty = () => ({ totalCost: 0, calls: 0, unpricedCalls: 0, byModel: {} });

    it('keeps the harness\'s own spend in the totals and also apart', () => {
      const spend = empty();
      const router = { totalCost: 0.01, calls: 1, unpricedCalls: 0, byModel: { 'anthropic/haiku': { calls: 1, cost: 0.01, unpricedCalls: 0 } } };
      addSpend(spend, { totalCost: 0.5, calls: 2, unpricedCalls: 0, byModel: { 'claude/opus': { calls: 2, cost: 0.5, unpricedCalls: 0 } } });
      addSpend(spend, { ...router, harness: router });
      const row = costRow(spend, false, 0);
      expect(row.total).toBeCloseTo(0.51);
      expect(row.calls).toBe(3);
      expect(Object.keys(row.byModel).sort()).toEqual(['anthropic/haiku', 'claude/opus']);
      expect(row.harness).toEqual({ total: 0.01, calls: 1, unpricedCalls: 0, byModel: { 'anthropic/haiku': { calls: 1, cost: 0.01, unpricedCalls: 0 } } });
      expect(row.failedAttempts).toBeUndefined();
    });

    it('a row with no harness spend has the shape it always had', () => {
      const spend = empty();
      addSpend(spend, { totalCost: 0.2, calls: 1, unpricedCalls: 0, byModel: {}, harness: empty() });
      expect(Object.keys(costRow(spend, true, 2)).sort()).toEqual(['byModel', 'calls', 'failedAttempts', 'reusedGeneration', 'total', 'unpricedCalls']);
    });
  });
});
