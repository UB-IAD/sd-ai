const BASELINE_TOKEN_USAGE = 3000;
const TOKENS_PER_MINUTE = 30_000;
const REQUESTS_PER_MINUTE = 400;

// sd-ai's own engines are served over the protocol by its bridge (evals/bridges/sd-ai/server.js).
const SD_AI_BRIDGE_LAUNCH = 'node evals/bridges/sd-ai/server.js --port {port} --engine ';

/**
 * Where a config's system is, when the config does not say: a config that names an `engine` and
 * neither a `launch` command nor a `url` is one of sd-ai's engines, launched through sd-ai's bridge.
 * An application's config always says (`url` for one already running, `launch` for one the harness
 * starts), and is returned as it is.
 * @param {Object} engineConfig An experiment's engine config
 * @returns {Object} The config, with the bridge's launch command when it named neither
 */
function withDefaultLaunch(engineConfig) {
  if (engineConfig.launch || engineConfig.url || !engineConfig.engine) return engineConfig;
  return { ...engineConfig, launch: SD_AI_BRIDGE_LAUNCH + engineConfig.engine };
}

function applyDefaultLimits(engineConfig) {
  const limits = {
    tokensPerMinute: TOKENS_PER_MINUTE,
    requestsPerMinute: REQUESTS_PER_MINUTE,
    baselineTokenUsage: BASELINE_TOKEN_USAGE,
    ...engineConfig.limits,
  };
  return { ...engineConfig, limits };
}

// A category's filter in an experiment: true (every group), false (none), an array of group names,
// or an object of group name to true (the whole group) or an array of test names (only those tests).
function loadCategoryTests(groups, filter) {
  if (filter === true) return groups;
  if (filter === false) return {};
  if (Array.isArray(filter)) {
    return Object.fromEntries(
      Object.entries(groups).filter(([groupName, _]) => {
        return filter.includes(groupName);
      })
    );
  }
  return Object.fromEntries(
    Object.entries(groups)
      .filter(([groupName, _]) => filter[groupName] !== undefined && filter[groupName] !== false)
      .map(([groupName, tests]) => [groupName, filter[groupName] === true ? tests : tests.filter((t) => filter[groupName].includes(t.name))])
  );
}

// What a category filter names that the category does not have: a group, or a test of a group. Such
// a name selects nothing, silently, so a typo in an experiment file would otherwise just shrink the run.
// Returns `group` or `group / test` strings, in the filter's order.
function unknownFilterNames(groups, filter) {
  if (filter === true || filter === false || filter === undefined || filter === null) return [];
  if (Array.isArray(filter)) return filter.filter((groupName) => !(groupName in groups));
  const unknown = [];
  for (const [groupName, selection] of Object.entries(filter)) {
    if (!(groupName in groups)) {
      if (selection !== false) unknown.push(groupName);
      continue;
    }
    if (!Array.isArray(selection)) continue;
    const names = new Set(groups[groupName].map((t) => t?.name));
    for (const testName of selection) if (!names.has(testName)) unknown.push(`${groupName} / ${testName}`);
  }
  return unknown;
}

function buildTestEntry(test, engineConfig, engineConfigName, categoryName, groupName) {
  return {
    engineConfig,
    engineConfigName,
    category: categoryName,
    group: groupName,
    testParams: test,
  };
}

function loadTestsForEngine(allTests, engineConfig, engineConfigName) {
  return Object.entries(allTests).flatMap(([categoryName, groups]) => {
    return Object.entries(groups).flatMap(([groupName, tests]) => {
      return tests
        .filter((test) => startingFormatFor(test, engineConfig) !== null)
        .map((test) => buildTestEntry(test, engineConfig, engineConfigName, categoryName, groupName));
    });
  });
}

// A test that starts from a model in the app's own format (`additionalParameters.startingModels`,
// keyed by format) applies to an app only when the config's `startingFormats` names one of them.
// Returns the format to send, the first of the config's formats the test has; undefined when the
// test needs no starting files; null when it does and the app opens none of its formats (the test
// does not apply to this app: it is left out, not failed).
function startingFormatFor(test, engineConfig) {
  const variants = test?.additionalParameters?.startingModels;
  if (!variants) return undefined;
  const formats = Array.isArray(engineConfig.startingFormats) ? engineConfig.startingFormats : [];
  return formats.find((f) => Array.isArray(variants[f])) ?? null;
}

// The tests left out of an engine config because it opens none of their starting formats, as
// `category / group / test` strings, so a run can say what its scores do not cover.
function notApplicableTests(allTests, engineConfig) {
  return Object.entries(allTests).flatMap(([categoryName, groups]) =>
    Object.entries(groups).flatMap(([groupName, tests]) =>
      tests.filter((test) => startingFormatFor(test, engineConfig) === null).map((test) => `${categoryName} / ${groupName} / ${test.name}`)
    )
  );
}

// Backoff, scoped per engine config. A retrying test's siblings are pointed at the same
// provider, so backing one test off politely while the other thirty keep calling at full
// rate is exactly what turns a single 429 into a wave of them. Holding the whole config
// gives the provider real quiet time, and leaves every other config running at full speed.
function createEngineBackoff() {
  const until = new Map();

  return {
    // Extends an existing hold rather than shortening it: two tests failing at once should
    // leave the config paused for the longer of the two delays.
    hold(engineConfigName, ms) {
      const deadline = Date.now() + ms;
      if (deadline > (until.get(engineConfigName) ?? 0)) {
        until.set(engineConfigName, deadline);
      }
    },

    // Loops rather than sleeping once, because a concurrent failure can push the hold
    // further out while this caller is already waiting on it. Costs nothing on a healthy
    // config: with no hold recorded the first check falls through without awaiting.
    async wait(engineConfigName) {
      for (;;) {
        const remaining = (until.get(engineConfigName) ?? 0) - Date.now();
        if (remaining <= 0) return;
        await new Promise((resolve) => setTimeout(resolve, remaining));
      }
    },
  };
}

// Errors that belong to one test rather than to the app or its provider: the test is scored as failed
// and its config carries on. Either the app said so (a non-200 with "scope": "test", carried here as
// errScope) or the error text carries one of the given prefixes (sd-ai's own engines, which only
// return text).
function isTestLevelError(generateResponse, prefixes) {
  if (isDeclaredTestFailure(generateResponse)) return true;
  const err = String(generateResponse?.err ?? '');
  return prefixes.some((prefix) => err.includes(prefix));
}

// An error the app declared to be this test's own: never retried, since the app has said a retry
// would fail the same way.
function isDeclaredTestFailure(generateResponse) {
  return generateResponse?.errScope === 'test';
}

// At most `max` tasks of one config at a time (`maxConcurrentSessions`). With no limit (undefined or
// null) every task runs at once, as before. Tasks start in the order they asked.
function createConcurrencyLimit(max) {
  if (max === undefined || max === null) return { run: (task) => task() };
  if (!Number.isInteger(max) || max < 1) throw new Error(`maxConcurrentSessions must be a positive integer; got ${max}`);
  let running = 0;
  const waiting = [];
  // A finishing task hands its slot straight to the next waiter, so a task arriving in between can
  // never take it as well.
  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else running -= 1;
  };
  return {
    async run(task) {
      if (running >= max) await new Promise((resolve) => waiting.push(resolve));
      else running += 1;
      try {
        return await task();
      } finally {
        release();
      }
    },
  };
}

/**
 * Fold one attempt's cost into a running total for the test. `harness`, when present, is the part
 * of the cost the harness itself spent (the scripted user's router): it is in the totals and in
 * byModel like everything else, and also kept apart so a reader can tell the app's spend from it.
 */
function addSpend(total, accounting) {
  if (!accounting) return total;
  total.totalCost += accounting.totalCost;
  total.calls += accounting.calls;
  total.unpricedCalls += accounting.unpricedCalls;
  for (const [model, per] of Object.entries(accounting.byModel)) {
    const entry = (total.byModel[model] ??= { calls: 0, cost: 0, unpricedCalls: 0 });
    entry.calls += per.calls;
    entry.cost += per.cost;
    entry.unpricedCalls += per.unpricedCalls;
  }
  if (accounting.harness && accounting.harness.calls > 0) {
    total.harness ??= { totalCost: 0, calls: 0, unpricedCalls: 0, byModel: {} };
    addSpend(total.harness, { ...accounting.harness, harness: null });
  }
  return total;
}

/** A test row's `cost` from the spend summed over its attempts (see addSpend). */
function costRow(spend, reusedGeneration, failedAttempts) {
  return {
    // USD for the generation behind this test, summed over every attempt it took.
    // `unpricedCalls` is what keeps this honest: a call with no price contributes
    // nothing to the total, so a non-zero count means `total` is a lower bound.
    total: spend.totalCost,
    calls: spend.calls,
    unpricedCalls: spend.unpricedCalls,
    byModel: spend.byModel,
    // What the harness spent itself (already in the figures above), when it spent anything.
    ...(spend.harness ? {
      harness: {
        total: spend.harness.totalCost,
        calls: spend.harness.calls,
        unpricedCalls: spend.harness.unpricedCalls,
        byModel: spend.harness.byModel,
      },
    } : {}),
    reusedGeneration,
    ...(failedAttempts > 0 ? { failedAttempts } : {}),
  };
}

export {
  BASELINE_TOKEN_USAGE,
  TOKENS_PER_MINUTE,
  REQUESTS_PER_MINUTE,
  applyDefaultLimits,
  withDefaultLaunch,
  loadCategoryTests,
  unknownFilterNames,
  buildTestEntry,
  loadTestsForEngine,
  startingFormatFor,
  notApplicableTests,
  createEngineBackoff,
  isTestLevelError,
  isDeclaredTestFailure,
  createConcurrencyLimit,
  addSpend,
  costRow,
};
