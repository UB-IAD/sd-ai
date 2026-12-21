// First: settles the environment before config.js reads it (see harnessEnv.js).
import "./harnessEnv.js";

import dataForge from "data-forge";

import { spawnSync } from "child_process";
import fs from "fs";
import path from "path";

import { RateLimiter } from "limiter";
import { Tiktoken } from "js-tiktoken/lite";
import o200k_base from "js-tiktoken/ranks/o200k_base";
const enc = new Tiktoken(o200k_base);

import cliProgress from "cli-progress";
import chalk from "chalk";
import prompts from "prompts";

import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { ANTHROPIC_REFUSAL_PREFIX } from "../utilities/LLMWrapper.js";
import { printTable, pivotAndUnstack, uniqueFileId } from "./helpers.js";
import {
  BASELINE_TOKEN_USAGE,
  TOKENS_PER_MINUTE,
  REQUESTS_PER_MINUTE,
  applyDefaultLimits, withDefaultLaunch,
  loadCategoryTests,
  unknownFilterNames,
  loadTestsForEngine,
  startingFormatFor,
  notApplicableTests,
  createEngineBackoff,
  isTestLevelError,
  isDeclaredTestFailure,
  createConcurrencyLimit,
  addSpend,
  costRow,
} from "./runHelpers.js";
import { runConversation, toGeneratedResponse, isConversation } from "./conversation.js";
import { openSession, isIndividualBasedMode } from "./protocol/client.js";
import { executeRunPlan } from "./utilities/individualModels/runPlan.js";
import { withCostAccounting } from "../utilities/costAccounting.js";
import { startApp, relaunchIfExited as relaunchApp } from "./protocol/launch.js";
import { startCostListener, addCosts } from "./protocol/costListener.js";
import { startAnalysisService, ANALYSIS_TOOLS, mergeServedCalls } from "./protocol/analysisService.js";

import "dotenv/config";

// Running evals: silence the shared logger (used by the judges, and by the sd-ai bridge, which
// inherits this environment) so its debug output doesn't interleave with the progress bar and
// result tables. The logger re-reads this flag on every call, so it takes effect for modules
// already imported above as well as the categories loaded dynamically below. Set SDAI_TEST_MODE
// explicitly to opt out (e.g. SDAI_TEST_MODE=false) when you need the logs while debugging.
process.env.SDAI_TEST_MODE ??= 'true';
// Loaded from .env just above, after harnessEnv.js removed it: removed again so no app the harness
// launches inherits it (see harnessEnv.js).
delete process.env.TOKEN_REPORTER_URL;

const argv = yargs(hideBin(process.argv))
  .option("experiment", {
    alias: "e",
    type: "string",
    description: "Experiment configuration file to use",
    demandOption: true,
  })
  .help().argv;

const experiment = JSON.parse(fs.readFileSync(argv.experiment, "utf8"));
const experimentName = path.basename(path.resolve(argv.experiment)).split(".")[0];

// Normalize verbose flag to integer levels
// false or undefined -> 0, true -> 2, otherwise use the integer value
if (experiment.verbose === false || experiment.verbose === undefined) {
  experiment.verbose = 0;
} else if (experiment.verbose === true) {
  experiment.verbose = 2;
}

const files = fs.readdirSync('.');
const inProgressFileSuffix = "_in_progress.jsonl"
const matchingFiles = files.filter(file => file.includes(`${experimentName}${inProgressFileSuffix}`));

let previousResults = []
let isContinuing = false;
let experimentResultsName;

if (matchingFiles.length > 0) {
    // SDAI_NONINTERACTIVE=1 skips the interactive resume prompt — needed for
    // background/CI runs (prompts hangs on a non-TTY stdin). Defaults to
    // resuming, the same answer the prompt's initial state gives.
    const response = process.env.SDAI_NONINTERACTIVE === '1'
      ? { resume: true }
      : await prompts({
          type: 'toggle',
          name: 'resume',
          message: 'Do you want to resume previous evaluation run? Selecting no will discard previous in progress results.',
          initial: true,
          active: 'yes',
          inactive: 'no'
        });
    isContinuing = response.resume;
    if (isContinuing && matchingFiles.length > 1) {
      console.log(chalk.red(chalk.bold("Found multiple in progress experiment runs. Please delete all files you don't wish to resume from.")));
      matchingFiles.forEach(f => {
        console.log("- " + f)
      })
      process.exit(1)
    }
    if (!isContinuing) {
      matchingFiles.forEach(f => {
        fs.unlinkSync(f);
      });
    }
    console.log()
}

if (isContinuing) {
  const previousFileName = matchingFiles[0];
  previousResults = fs.readFileSync(previousFileName, 'utf-8').split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l))
  experimentResultsName = previousFileName.replace(inProgressFileSuffix,"")
} else {
  const experimentId = uniqueFileId();
  experimentResultsName = `${experimentId}_${experimentName}`;
}


// Groups and tests an experiment's category filters name that do not exist: they select nothing.
const unknownFilterWarnings = new Set();
// Per engine config, the tests it was not given because its app opens none of their starting formats.
const notApplicable = {};

// goal of tests is to create a pretty flat denormaized structure
// but all keyed on engine name so that we can easily rate limit by engine
const tests = Object.fromEntries(
  (await Promise.all(
    Object.entries(experiment.engineConfigs)
      .map(async ([engineConfigName, rawEngineConfig]) => {
        const engineConfig = withDefaultLaunch(applyDefaultLimits(rawEngineConfig));

        const allTests = Object.fromEntries(
          await Promise.all(
            Object.entries(experiment.categories).map(async ([categoryName, filter]) => {
              const { groups } = await import(`./categories/${categoryName}.js`);
              for (const unknown of unknownFilterNames(groups, filter)) unknownFilterWarnings.add(`${categoryName} / ${unknown}`);
              return [categoryName, loadCategoryTests(groups, filter)];
            })
          )
        );

        const skipped = notApplicableTests(allTests, engineConfig);
        if (skipped.length > 0) notApplicable[engineConfigName] = skipped;
        return [engineConfigName, loadTestsForEngine(allTests, engineConfig, engineConfigName)];
      })
  ))
  .filter(entry => entry[0] !== undefined)
);

// A provider 503/429/timeout is a fact about the provider, not about the engine under
// test, so an errored generation is retried rather than scored as a failure.
//
// What happens once the retries are exhausted depends on what kind of error it was, and
// TEST_LEVEL_ERROR_PREFIXES below draws the line. An error that belongs to this one
// generation — a safety refusal, a model emitting output its own engine rejects — scores
// the test as a failure and the config carries on: the model did fail the test, and every
// other prompt would have run fine.
//
// Anything else stops that ENGINE CONFIG. It does not drop the test and carry on: a
// leaderboard missing a test scores that engine over a smaller set than the others, which
// is a silently wrong number rather than an obviously absent one.
//
// The stop is scoped to the engine config that failed, not the whole run. One provider
// being down says nothing about the others, and halting them too used to throw away every
// test still queued behind their rate limiters — hundreds of tests that would have
// finished fine. The other configs now run to completion, so the resume has far less to
// redo. The run as a whole still refuses to publish (see failedTests below): completed
// work stays in <experiment>_in_progress.jsonl and re-running the same experiment resumes
// from there, re-attempting only what is missing.
const MAX_GENERATION_RETRIES = 3;
const RETRY_BASE_DELAY_MS = 2000;

// Engine configs that have had a test exhaust its retries. Checked at the point of
// spending so tests still queued behind that config's rate limiter don't buy tokens for a
// config that is already stopping — while tests of every other config carry on.
const stoppedEngineConfigs = new Set();

// Errors that are a property of THIS test's generation rather than of the provider's
// health. Exhausting the retries on one of these scores the test as a failure and lets
// the config carry on; anything else still stops the config, which is what keeps a dead
// provider or a bad key from buying 93 tests' worth of tokens to fail 93 times.
//
// The distinction is which of the two would have run fine: a refusal or a model emitting
// invalid output says nothing about the next prompt, so stopping over it throws away a
// whole config's rows to record one failure. That is not hypothetical — stopping on a
// refusal once cost quantitative-claude-sonnet-5 28 of its 93 rows, and stopping on
// SDCodeError cost quantitative-sdcode-claude-opus-5 23 of its 93 over two tests where
// the model referenced a component it never declared. Both are real results: the model
// failed the test. Recording them as failures is more honest than a hole in the board.
//
// Matched on the error text because that is all an engine returns — engines flatten to
// `{ err: String(e) }`, so there is no error class left to check by the time it lands here.
const TEST_LEVEL_ERROR_PREFIXES = [
    // A safety classifier declined this one prompt.
    ANTHROPIC_REFUSAL_PREFIX,
    // quantitative-sdcode's validator rejecting the model's own SDCode output.
    'SDCodeError',
];

// An app can also say an error is one test's own: a non-200 with "scope": "test" (SPEC.md). That
// is scored as a failed test straight away, with no retries.

// Retry backoff, held per engine config rather than per test — see createEngineBackoff.
const engineBackoff = createEngineBackoff();

const failedTests = [];

console.log(chalk.blue("Experiment Configuration:"));
console.log("Experiment Name: " + experimentResultsName);
if (isContinuing) {
  console.log(`  will attempt to use ${previousResults.length} previously saved test results`);
}
console.log("Sequential: " + (experiment.sequential || "false"));
console.log("Verbose: " + experiment.verbose);
console.log(`On error: retry up to ${MAX_GENERATION_RETRIES}x, then score the test as a failure (refusals, invalid model output) or stop the config and keep progress for resume (anything else). An app error with "scope": "test" scores the test as a failure at once`);
console.log();
for (const [configName, skipped] of Object.entries(notApplicable)) {
  console.log(chalk.yellow(`Not applicable to ${configName} (no starting model in a format its startingFormats names), left out of its scores: ${skipped.length} test(s)`));
  for (const name of skipped) console.log(chalk.yellow(`  ${name}`));
  console.log();
}
if (unknownFilterWarnings.size > 0) {
  console.log(chalk.yellow(`Warning: the experiment's category filters name ${unknownFilterWarnings.size} group(s) or test(s) that do not exist, and select nothing:`));
  for (const unknown of unknownFilterWarnings) console.log(chalk.yellow(`  ${unknown}`));
  console.log();
}

console.log(chalk.blue("Engine Configurations:"));
printTable(
  new dataForge.DataFrame({
    values: Object.entries(tests).map(([engineConfigName, engineTests]) => {
      return {
        engineConfigName: engineConfigName,
        engine: engineTests[0].engineConfig.engine ?? "",
        app: engineTests[0].engineConfig.url ?? (engineTests[0].engineConfig.launch ? "launched" : ""),
        "tokensPerMinute (TPM)":
          engineTests[0].engineConfig.limits.tokensPerMinute +
          (engineTests[0].engineConfig.limits.tokensPerMinute !=
          TOKENS_PER_MINUTE
            ? "*"
            : ""),
        "requestsPerMinute (RPM)":
          engineTests[0].engineConfig.limits.requestsPerMinute +
          (engineTests[0].engineConfig.limits.requestsPerMinute !=
          REQUESTS_PER_MINUTE
            ? "*"
            : ""),
        baselineTokenUsage:
          engineTests[0].engineConfig.limits.baselineTokenUsage +
          (engineTests[0].engineConfig.limits.baselineTokenUsage !=
          BASELINE_TOKEN_USAGE
            ? "*"
            : ""),
      };
    }),
  })
);
console.log("* indicates override of default values");
console.log();
console.log();

console.log(chalk.blue("Test Configurations:"));
const exampleTest = Object.entries(tests)[0][1];
printTable(
  new dataForge.DataFrame({
    values: exampleTest,
  })
    .subset(["category", "group"])
    .pivot(["category", "group"], "prompt", (series) => series.count())
    .renameSeries({
      prompt: "# tests",
    })
);

console.log();

console.log("Press enter to run this experiment...");

if (process.env.SDAI_NONINTERACTIVE !== '1') {
  if (process.platform === "win32") {
    spawnSync("pause", { shell: true, stdio: [0, 1, 2] });
  } else {
    spawnSync("read _", { shell: true, stdio: [0, 1, 2] });
  }
}


// Every system under test is an app reached over the protocol in evals/protocol/SPEC.md, sd-ai's
// own engines included (through evals/bridges/sd-ai). The URL of each config's app, filled in once
// the apps are started below.
const appUrls = new Map();
const appStops = [];
// What the harness launched itself, by config: started again if it exits mid-run (see relaunchIfExited).
const launchedApps = new Map();
const MAX_RELAUNCHES = 5;

/**
 * An app the harness launched that has exited (it crashed, say) is started again, so the test's retry
 * reaches a running app rather than a dead port. At most MAX_RELAUNCHES times per config. Every test
 * in flight when it crashed asks; they share one restart (see launch.js relaunchIfExited).
 */
async function relaunchIfExited(engineConfigName) {
  const launched = launchedApps.get(engineConfigName);
  await relaunchApp(launched, MAX_RELAUNCHES, async (restart) => {
    console.error(chalk.yellow(`${engineConfigName}: its app exited; starting it again (${restart} of ${MAX_RELAUNCHES})`));
    try {
      const app = await startApp(engineConfigName, launched.engineConfig, experimentResultsName);
      launched.app = app;
      appUrls.set(engineConfigName, app.url);
      appStops.push(app.stop);
    } catch (err) {
      console.error(chalk.red(`${engineConfigName}: could not start its app again: ${err.message}`));
    }
  });
}
const stopApps = () => { while (appStops.length) appStops.pop()(); };
process.on("exit", stopApps);
for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]]) {
  process.on(signal, () => { stopApps(); process.exit(code); });
}

// The session slots of each config with `maxConcurrentSessions` (see runHelpers createConcurrencyLimit).
const sessionLimits = new Map();
const sessionLimit = (engineConfig, engineConfigName) => {
  if (!sessionLimits.has(engineConfigName)) sessionLimits.set(engineConfigName, createConcurrencyLimit(engineConfig.maxConcurrentSessions));
  return sessionLimits.get(engineConfigName);
};

// A bad `maxConcurrentSessions` is refused now, not when the config's first test asks for a slot.
for (const [engineConfigName, engineTests] of Object.entries(tests)) {
  try {
    sessionLimit(engineTests[0].engineConfig, engineConfigName);
  } catch (err) {
    console.error(chalk.red(chalk.bold(`${engineConfigName}: ${err.message}`)));
    process.exit(1);
  }
}

// Cost reported by an AI service the app talks to (see evals/protocol/costListener.js): one
// listener per `costReportPort`, shared by every config that names it. The calls it hears are told
// apart only by when they arrive, so this needs one test at a time.
const costListeners = new Map();
for (const [engineConfigName, engineTests] of Object.entries(tests)) {
  const port = engineTests[0].engineConfig.costReportPort;
  if (port === undefined || costListeners.has(port)) continue;
  if (!experiment.sequential) {
    console.error(chalk.red(chalk.bold(`${engineConfigName} sets costReportPort, which needs "sequential": true at the top of the experiment file`)));
    process.exit(1);
  }
  try {
    const listener = await startCostListener(port);
    costListeners.set(port, listener);
    appStops.push(listener.stop);
  } catch (err) {
    console.error(chalk.red(chalk.bold(`Could not listen for cost reports on port ${port}: ${err.message}`)));
    process.exit(1);
  }
}

// Start every app the experiment launches itself (`launch`), or note where an already-running one
// is (`url`). A config whose every test is already in the resume file needs no app at all.
for (const [engineConfigName, engineTests] of Object.entries(tests)) {
  const allCached = engineTests.every((test) => previousResults.some((r) =>
    r.engineConfigName == test.engineConfigName && r.category == test.category &&
    r.group == test.group && r.testParams.name == test.testParams.name));
  if (allCached) continue;
  try {
    // `{costUrl}` in a launch command is where that config's cost listener hears reports.
    const engineConfig = { ...engineTests[0].engineConfig };
    const listener = costListeners.get(engineConfig.costReportPort);
    if (engineConfig.launch && listener) engineConfig.launch = engineConfig.launch.replaceAll("{costUrl}", listener.url);
    const app = await startApp(engineConfigName, engineConfig, experimentResultsName);
    appUrls.set(engineConfigName, app.url);
    appStops.push(app.stop);
    launchedApps.set(engineConfigName, { app, engineConfig, restarts: 0, relaunching: null });
  } catch (err) {
    console.error(chalk.red(chalk.bold(`Could not start the app for ${engineConfigName}: ${err.message}`)));
    process.exit(1);
  }
}

const progress = new cliProgress.MultiBar(
  {
    clearOnComplete: true,
    hideCursor: true,
    format:
      "{bar} | ETA: {eta}s | {earlyResults} = {value} of {total} | {engineConfigName} | {inProgress}",
    stream: experiment.verbose > 0
    ? fs.createWriteStream(process.platform === "win32" ? "NULL" : "/dev/null")
    : process.stderr,

  },
  cliProgress.Presets.rect
);

const printProgress = (s) => {
  if (s.size === 0) return "[paused for rate limiting]";
  return `[${s.size} generating]: ${Array.from(s).join(", ")})`;
};

const printEarlyResults = (r) => {
  // cute little check or x emoji response for pass/fail
  return `${chalk.bold(chalk.green(r[true]))} + ${chalk.bold(
    chalk.red(r[false])
  )}`;
};

// Cache of in-flight engine generations, keyed on the engine + generation inputs. Some categories
// (e.g. policyGuidance) split one engine response into several tests that each grade a different
// criterion of the same discussion; those sibling tests share identical prompt/model/parameters
// and so map to one cache entry, meaning the (often expensive) engine runs once and every sibling
// reuses its result. Storing the promise lets concurrently-scheduled siblings await one call.
const generationCache = new Map();


// The evals' analysis tools for apps other than sd-ai's bridge: one service for the run, started the
// first time a test asks for them.
let analysisServicePromise = null;
const analysisService = () => {
  analysisServicePromise ??= startAnalysisService().then((service) => {
    appStops.push(service.stop);
    return service;
  });
  return analysisServicePromise;
};

// How long one turn may take before the app is treated as hung. Agent turns can legitimately run
// for many minutes, so this is generous; a config can set its own `turnTimeoutMs`.
const TURN_TIMEOUT_MS = 60 * 60 * 1000;

/**
 * Hold one test's conversation with its config's app. Resolves to the same `{ value, accounting }`
 * shape withCostAccounting gave when engines ran in-process: `value` is what the category grades
 * (or `{ err }`), `accounting` what every turn reported spending, failed turns included.
 */
async function generateThroughApp(test, additionalParameters) {
  // `turns` and `userScript` drive the conversation and never reach the app: the scripted user's
  // fact bank is what the agent is meant to draw out.
  const { turns, userScript, startingModels, ...parameters } = additionalParameters;
  // Each upload gets the id the process check for "read an uploaded document" looks for in a read's
  // arguments (evals/utilities/toolLog.js readUpload). sd-ai names its uploads this way already;
  // another app's read of the file by its own path or file name counts too.
  if (Array.isArray(parameters.attachments)) {
    parameters.attachments = parameters.attachments.map((a, i) => ({ ...a, id: `eval-file-${i + 1}` }));
  }
  const setup = {
    mode: parameters.mode ?? null,
    model: test.testParams["currentModel"] === undefined ? null : structuredClone(test.testParams["currentModel"]),
    parameters,
    userPresent: isConversation(turns, userScript),
  };
  // A starting model in the app's own format (individual-based tests): the variant for the first
  // format the config names that the test has.
  if (startingModels) {
    const format = startingFormatFor(test.testParams, test.engineConfig);
    setup.files = startingModels[format].map((f) => ({ ...f, format }));
  }

  const accounting = { totalCost: 0, calls: 0, unpricedCalls: 0, byModel: {} };
  const charge = (cost) => {
    // An app that reports no cost leaves the total a lower bound, and says so.
    if (!cost) { accounting.calls += 1; accounting.unpricedCalls += 1; return; }
    addSpend(accounting, {
      totalCost: cost.total ?? 0,
      calls: cost.calls ?? 1,
      unpricedCalls: cost.unpricedCalls ?? 0,
      byModel: cost.byModel ?? {},
    });
  };

  // What the AI service the app talks to reported during a turn, if the config listens for it. Added
  // to what the app itself reported (its own calls), so the two together are the turn's cost.
  const listener = costListeners.get(test.engineConfig.costReportPort);
  const session = openSession(appUrls.get(test.engineConfigName), setup, test.engineConfig.turnTimeoutMs ?? TURN_TIMEOUT_MS);
  // A test that gives the agent the evals' analysis tools: the app is told where they are served
  // (see evals/protocol/analysisService.js), and the service knows this session's calibration data
  // until the test ends. sd-ai's bridge serves them itself from `parameters` and ignores this.
  let analysis = null;
  if (parameters.analysisTools) {
    analysis = await analysisService();
    analysis.register(session.id, parameters.calibrationData ?? null);
    setup.analysis = { url: analysis.url, session: session.id, tools: ANALYSIS_TOOLS };
  }
  const send = async (text) => {
    const since = listener?.mark();
    const heard = () => listener ? listener.take(since) : Promise.resolve(null);
    try {
      const turn = await session.send(text);
      charge(addCosts(turn.cost ?? null, await heard()));
      // The analysis calls the service served during this turn join the turn's tool calls, unless
      // the app reported them itself.
      if (analysis) {
        const toolCalls = mergeServedCalls(turn.toolCalls, analysis.takeServed(session.id));
        return toolCalls === undefined ? turn : { ...turn, toolCalls };
      }
      return turn;
    } catch (err) {
      // A failed turn's analysis calls belong to no turn the graders see.
      analysis?.takeServed(session.id);
      const cost = addCosts(err.cost ?? null, await heard());
      if (cost) charge(cost);
      // An app that died mid-turn: started again now, so this test's retry finds it running.
      await relaunchIfExited(test.engineConfigName);
      throw err;
    }
  };

  // The harness makes LLM calls of its own during a conversation (the scripted user's router), and
  // a test's row has always been charged for them. Counted here, beside what the app reported.
  const { value: outcome, accounting: harnessSpend } = await withCostAccounting(async () => {
    try {
      const result = await runConversation(send, {
        prompt: test.testParams["prompt"],
        turns,
        userScript,
        // Agents get one nudge when a build ends with an empty model; see conversation.js.
        correctEmptyModel: test.engineConfig.correctEmptyModel === true && !String(parameters.mode ?? "").endsWith("-discuss"),
      });
      const response = toGeneratedResponse(result);
      // Individual-based modes: the harness never runs the model itself. It asks the app for the
      // runs the category's grader needs, before the session ends, and records the answers, so
      // grading (and any regrade) reads recorded numbers only.
      if (isIndividualBasedMode(parameters.mode)) {
        const { runPlan } = await import(`./categories/${test.category}.js`);
        response.runs = await executeRunPlan(session, runPlan(test.testParams["expectations"]));
      }
      // The files this test attached, as the app was given them: a read naming one counts as
      // reading the upload (evals/utilities/toolLog.js readUpload).
      if (Array.isArray(parameters.attachments)) response.attachments = parameters.attachments;
      return { value: response };
    } catch (err) {
      // An error the app said is this test's own (`"scope": "test"`) is scored, not retried.
      return { value: { err: err?.message ?? String(err), ...(err?.scope === "test" ? { errScope: "test" } : {}) } };
    } finally {
      await session.end();
      analysis?.unregister(session.id);
    }
  });
  addSpend(accounting, { ...harnessSpend, harness: harnessSpend });
  return { value: outcome.value, accounting };
}

const runEngineTests = async ([engineConfigName, engineTests]) => {
  const tokenLimitConfig = {
    tokensPerInterval: engineTests[0].engineConfig.limits.tokensPerMinute,
    interval: "minute",
  };
  const requestLimitConfig = {
    tokensPerInterval: engineTests[0].engineConfig.limits.requestsPerMinute,
    interval: "minute",
  };

  const requestLimiter = new RateLimiter(requestLimitConfig);
  const tokenLimiter = new RateLimiter(tokenLimitConfig);

  const inProgress = new Set();
  const earlyResults = { true: 0, false: 0 };
  const engineBar = progress.create(engineTests.length, 0, {
    engineConfigName,
    earlyResults: printEarlyResults(earlyResults),
    inProgress: printProgress(inProgress),
  });
  if (experiment.verbose > 0)
    console.log(chalk.blue(`Running tests for: ${engineConfigName}`));

  let testRuns = [];
  if (experiment.sequential) {
    testRuns = await engineTests.reduce(async (promise, test) => {
      const acc = await promise;
      const result = await runSingleTest(
        test,
        requestLimiter,
        tokenLimiter,
        inProgress,
        earlyResults,
        engineBar
      );

      return [...acc, result];
    }, Promise.resolve([]));
  } else {
    testRuns = await Promise.all(
      engineTests.map((test) =>
        runSingleTest(
          test,
          requestLimiter,
          tokenLimiter,
          inProgress,
          earlyResults,
          engineBar
        )
      )
    );
  }

  // The bar counts skipped tests as progress, so a stopped config still ends at 100%.
  // Saying [Done] there is what makes a halted run read as a complete one.
  const stopped = stoppedEngineConfigs.has(engineConfigName);
  engineBar.update({ inProgress: stopped ? "[STOPPED - resume to finish]" : "[Done]" });
  if (experiment.verbose > 0)
    console.log(chalk.blue(
      stopped
        ? `Stopped early for: ${engineConfigName} (remaining tests skipped, resume to finish)`
        : `Finished all tests for: ${engineConfigName}`
    ));

  return testRuns;
};

const runSingleTest = async (
  test,
  requestLimiter,
  tokenLimiter,
  inProgress,
  earlyResults,
  engineBar
) => {
  const name = test.testParams["name"];
  const cachedResult = previousResults.find(r => {
    return (
      r.engineConfigName == test.engineConfigName && 
      r.category == test.category && 
      r.group == test.group &&
      r.testParams.name == test.testParams.name
    )
  })

  let testWithResult;
  if (cachedResult) {
    if (experiment.verbose > 0)
      console.log(chalk.blue(`No need to run "${name}" test, we already have results from previous experiment run.`));

    testWithResult = cachedResult;

  } else {
    const additionalTestParametersTokenCount =
      enc.encode(test.testParams["prompt"]).length +
      Object.entries(test.testParams.additionalParameters)
        .map(([_, v]) => {
          return enc.encode(String(v)).length; 
        })
        .reduce((a, b) => a + b, 0);

    const totalTokens =
      additionalTestParametersTokenCount +
      test.engineConfig.limits.baselineTokenUsage;

    if (experiment.verbose === 2)
      console.log(chalk.blue(`Starting test: ${name}. Awaiting rate limit. Requested additional ${additionalTestParametersTokenCount} tokens beyond the baselineTokenUsage (${test.engineConfig.limits.baselineTokenUsage})`));

    inProgress.add(name);
    engineBar.update({ inProgress: printProgress(inProgress) });

    // A deep copy for the same reason as the input model below: every config's copy of a
    // test shares these objects, and an engine may write to what it is handed.
    const additionalParameters = structuredClone({
      ...test.engineConfig.additionalParameters,
      ...test.testParams.additionalParameters,
    });

    if (experiment.verbose === 2) {
      console.log(additionalParameters)
    }

    // Reuse one engine generation across every test sharing the same engine, prompt, model, and
    // parameters (see generationCache). Only the first such test reserves rate-limit budget and
    // calls the engine; siblings await its result. The get/create/set below runs with no await in
    // between, so two concurrent siblings can never both miss and double-generate.
    // Individual-based modes record the app's runs with the generation, and which runs depends on
    // the category's run plan over this test's expectations, so those join the key there.
    const generationKey = JSON.stringify([
      test.engineConfigName,
      test.testParams["prompt"],
      test.testParams["currentModel"],
      additionalParameters,
      ...(isIndividualBasedMode(additionalParameters.mode)
        ? [test.category, test.testParams["expectations"]]
        : []),
    ]);

    // Attempt loop. Retries live here rather than in a recursive call with shared state:
    // the previous version threaded one errorTracker through every test of an engine
    // config, so in the default parallel mode a retry for one test spent the retry budget
    // of every other test in flight, and "same error twice" tripped on two unrelated tests.
    let generateResponse = null;
    let reusedGeneration = false;
    const attemptErrors = [];
    // Every attempt's tokens were really bought, so the row is charged for all of them —
    // reporting only the successful attempt would understate what the leaderboard cost.
    const spend = { totalCost: 0, calls: 0, unpricedCalls: 0, byModel: {} };
    // Engine time, summed over attempts on the same rule as spend: a test that generated
    // three times really did occupy the engine three times.
    //
    // This deliberately excludes everything before the engine call — the rate-limiter
    // queue and the backoff hold. Those are properties of how the run was scheduled, not
    // of the engine: with tests queued behind a shared limiter, a test's wait grows with
    // how many others were queued ahead of it, so including it made `duration` scale with
    // the size of the experiment and stop being comparable between runs.
    let generationMs = 0;

    for (let attempt = 0; attempt <= MAX_GENERATION_RETRIES; attempt++) {
      let generationPromise = generationCache.get(generationKey);
      // Whether this test is a sibling reusing a generation another test paid for. It
      // still reports that generation's full cost below, but only the originator's row
      // counts toward an experiment total — otherwise one engine call is billed once
      // per sibling and the total is inflated.
      reusedGeneration = !!generationPromise;
      if (!generationPromise) {
        generationPromise = (async () => {
          await requestLimiter.removeTokens(1);
          await tokenLimiter.removeTokens(totalTokens);

          // Checked after the wait, not before it: every parallel test clears the code
          // above within milliseconds of the run starting, so a check before the wait
          // would already have passed by the time anything failed.
          if (stoppedEngineConfigs.has(test.engineConfigName))
            return { value: { skipped: true }, accounting: null };

          // Another test of this config is backing off; wait it out before adding load.
          // Re-check the stop afterwards — the hold is long enough for that same test to
          // have exhausted its retries while we sat here.
          await engineBackoff.wait(test.engineConfigName);
          if (stoppedEngineConfigs.has(test.engineConfigName))
            return { value: { skipped: true }, accounting: null };

          if (experiment.verbose === 2)
            console.log(
              chalk.blue(`Rate limit passed ${name}, awaiting the app's response`)
            );

          // A config with `maxConcurrentSessions` holds at most that many sessions with its app at
          // once; the rest wait here for a slot.
          return sessionLimit(test.engineConfig, test.engineConfigName).run(async () => {
            if (stoppedEngineConfigs.has(test.engineConfigName))
              return { value: { skipped: true }, accounting: null };
            // The stopwatch starts here: both rate limiters, the backoff hold and the wait for a
            // session slot are above.
            const generationStart = Date.now();
            // The input model is handed over as a copy: every engine config's copy of a test
            // shares one test object (see generateThroughApp).
            const generated = await generateThroughApp(test, additionalParameters);
            // Siblings awaiting this same promise report the generation they are grading,
            // which is the number they should carry — they did no engine work of their own.
            return { ...generated, generationMs: Date.now() - generationStart };
          });
        })();
        generationCache.set(generationKey, generationPromise);
      }

      let accounting = null;
      let attemptMs = 0;
      try {
        ({ value: generateResponse, accounting, generationMs: attemptMs } = await generationPromise);
      } catch (err) {
        // An engine that throws instead of returning {err} would otherwise reject
        // Promise.all and take down the whole run. Treat it as any other failure.
        generateResponse = { err: err?.message ?? String(err) };
      }
      addSpend(spend, accounting);
      // A skipped or thrown attempt carries no timing; it also did no engine work.
      generationMs += attemptMs ?? 0;

      if (!generateResponse || !generateResponse.err) break;

      // This engine config is stopping already; don't burn retries on top of it.
      if (stoppedEngineConfigs.has(test.engineConfigName)) break;

      attemptErrors.push({ attempt: attempt + 1, error: generateResponse.err });

      // The app said this test failed (`"scope": "test"`): a retry would fail the same way, so the
      // test is scored now. The failure stays cached, so a sibling sharing this generation is
      // scored on it too rather than paying for the same failure again.
      if (isDeclaredTestFailure(generateResponse)) break;

      // A failed generation must not be cached: drop it so this retry, or a later
      // sibling, regenerates rather than inheriting the failure.
      generationCache.delete(generationKey);

      if (attempt < MAX_GENERATION_RETRIES) {
        // Backing off matters more than retrying: a 429 or an overloaded provider is
        // exactly what a fixed short delay walks straight back into.
        const delay = RETRY_BASE_DELAY_MS * 2 ** attempt;
        // Hold every test of this engine config, not just this one — see createEngineBackoff.
        engineBackoff.hold(test.engineConfigName, delay);
        if (experiment.verbose > 0)
          console.log(chalk.yellow(
            `Error on "${name}" (attempt ${attempt + 1}/${MAX_GENERATION_RETRIES + 1}), ` +
            `holding ${test.engineConfigName} for ${delay / 1000}s: ` +
            `${JSON.stringify(generateResponse.err).slice(0, 200)}`
          ));
        await engineBackoff.wait(test.engineConfigName);
      }
    }

    // Never started, because this test's engine config was already stopping when it
    // reached the front of the rate-limiter queue. Not a result and not a failure — the
    // resume will pick it up.
    if (generateResponse && generateResponse.skipped) {
      inProgress.delete(name);
      engineBar.increment(1, { inProgress: printProgress(inProgress) });
      return null;
    }

    if (generateResponse && generateResponse.err) {
      // Every attempt failed. Stop this engine config rather than dropping the test: the
      // completed work is already in the in-progress file, so the right move is to leave it
      // there for a resume instead of publishing a leaderboard with a hole in it. Every
      // other engine config keeps running — this one's provider is the thing that failed.
      //
      // Tests already in flight are deliberately not cancelled — they have been paid for,
      // and letting them finish means the resume has less to redo.
      //
      // A test-level error is the exception — see TEST_LEVEL_ERROR_PREFIXES. It says this
      // one generation failed, not that the provider is unhealthy, so it scores as a
      // failed test and the config carries on to its remaining rows.
      if (!isTestLevelError(generateResponse, TEST_LEVEL_ERROR_PREFIXES)) {
        stoppedEngineConfigs.add(test.engineConfigName);
        failedTests.push({
          engineConfigName: test.engineConfigName,
          engine: test.engineConfig.engine,
          category: test.category,
          group: test.group,
          name,
          attempts: attemptErrors,
          cost: spend,
        });

        inProgress.delete(name);
        engineBar.increment(1, { inProgress: printProgress(inProgress) });
        return null;
      }

      // Scored as a failure rather than dropped, so the config still reports 93 of 93
      // and the row carries why it failed. There is no `evaluate` call to make here:
      // the engine returned no model, so every expectation is unmet by definition and
      // there is nothing for a category to grade.
      testWithResult = structuredClone(test);
      testWithResult["duration"] = generationMs;
      testWithResult["generatedResponse"] = {
        err: generateResponse.err,
        ...(isDeclaredTestFailure(generateResponse) ? { errScope: "test" } : {}),
      };
      testWithResult["cost"] = costRow(spend, reusedGeneration, attemptErrors.length);
      testWithResult["failures"] = [{
        type: "Generation failed",
        details: isDeclaredTestFailure(generateResponse)
          ? `The app reported that this test failed: ${generateResponse.err}`
          : `The engine returned no model after ${attemptErrors.length} attempt(s). ` +
            `Last error: ${generateResponse.err}`,
      }];
      testWithResult["failureSummary"] = { "Generation failed": 1 };
      testWithResult["pass"] = false;
      testWithResult["name"] = name;

      if (experiment.verbose > 0) {
        console.log(chalk.bold(chalk.red(`Failed (no model generated): ${name}`)));
        console.log(generateResponse.err);
        console.log();
      }

      fs.appendFileSync(`${experimentResultsName}${inProgressFileSuffix}`, JSON.stringify(testWithResult) + "\n");

      inProgress.delete(name);
      earlyResults[false] += 1;
      engineBar.increment(1, { inProgress: printProgress(inProgress) });
      engineBar.update({ earlyResults: printEarlyResults(earlyResults) });
      return testWithResult;
    }

    testWithResult = structuredClone(test);
    // Engine time only — see generationMs above. Not schedule-to-done: that included the
    // rate-limiter queue, which is why this used to grow with the number of tests in a run.
    testWithResult["duration"] = generationMs;
    testWithResult["generatedResponse"] = generateResponse || {};
    testWithResult["cost"] = costRow(spend, reusedGeneration, attemptErrors.length);

    if (experiment.verbose === 2)
      console.log(
        chalk.blue(`Cost for ${name}: $${spend.totalCost.toFixed(6)} over ${spend.calls} LLM call(s)`) +
        (spend.unpricedCalls > 0 ? chalk.yellow(` (${spend.unpricedCalls} unpriced — total is a lower bound)`) : "") +
        (attemptErrors.length > 0 ? chalk.yellow(` [${attemptErrors.length} failed attempt(s) included]`) : "") +
        (reusedGeneration ? chalk.gray(" [reused a sibling test's generation]") : "")
      );

    if (experiment.verbose === 2) {
      console.log(
        chalk.blue(
          `Response returned: ${name}, awaiting evaluation of the generated response:`
        )
      );
      console.log(
        JSON.stringify(generateResponse, null, 2)
      );
      console.log();
      // pretty json print the expectations
      console.log(chalk.blue("Against these expectations:"));
      console.log(JSON.stringify(test.testParams["expectations"], null, 2));
    }

    const { evaluate } = await import(`./categories/${test.category}.js`);
    testWithResult["failures"] = await evaluate(
      testWithResult["generatedResponse"],
      test.testParams["expectations"]
    );
    // return count of each failure type
    testWithResult["failureSummary"] = testWithResult["failures"].reduce(
      (acc, failure) => {
        acc[failure.type] = (acc[failure.type] || 0) + 1;
        return acc;
      },
      {}
    );
    testWithResult["pass"] = testWithResult["failures"].length == 0;

    if (experiment.verbose > 0) {
      console.log(
        chalk.blue(
          `Finished evaluation in ${Math.round(
            testWithResult["duration"] / 1000
          )}s: ${name}`
        )
      );
      if (testWithResult["pass"]) {
        console.log(chalk.bold(chalk.green("Passed")));
      } else {
        console.log(chalk.bold(chalk.red("Failed")));
        testWithResult["failures"].forEach((failure) => {
          console.log(failure.details);
          console.log()
        });
      }
      console.log();
    }
    testWithResult["name"] = name;
    fs.appendFileSync(`${experimentResultsName}${inProgressFileSuffix}`, JSON.stringify(testWithResult) + "\n");
  }

  inProgress.delete(name);
  earlyResults[testWithResult["pass"]] += 1;
  engineBar.increment(1, { inProgress: printProgress(inProgress) });
  engineBar.update({ earlyResults: printEarlyResults(earlyResults) });

  return testWithResult;
};

const output = experiment.sequential
  ? await Object.entries(tests).reduce(async (promise, engineEntry) => {
      const acc = await promise;
      const result = await runEngineTests(engineEntry);
      return [...acc, result];
    }, Promise.resolve([]))
  : await Promise.all(Object.entries(tests).map(runEngineTests));

progress.stop();

// Dropped tests come back as null (see runSingleTest): a provider outage must not
// appear as a scored zero, so those rows never enter the results at all.
const responses = output.flat(1).filter(Boolean);
// A test exhausted its retries. Everything that finished is already in the in-progress
// file; nothing is summarised or published, and that file is deliberately left in place
// so re-running the same experiment resumes from it.
if (failedTests.length > 0) {
  const completed = responses.length;
  console.log();
  console.log(chalk.red(chalk.bold(
    `Stopped: ${failedTests.length} test(s) failed all ${MAX_GENERATION_RETRIES + 1} attempts.`
  )));
  console.log();

  const byConfig = {};
  for (const f of failedTests) (byConfig[f.engineConfigName] ??= []).push(f);

  // Scored rows per config, so the "stopped after N of M" line below reports what actually
  // landed rather than the progress bar's count, which includes the tests it skipped.
  const scoredByConfig = {};
  for (const r of responses) scoredByConfig[r.engineConfigName] = (scoredByConfig[r.engineConfigName] ?? 0) + 1;

  for (const [configName, failures] of Object.entries(byConfig)) {
    const scored = scoredByConfig[configName] ?? 0;
    const planned = tests[configName]?.length ?? 0;
    console.log(chalk.red(chalk.bold(
      `  ${configName} (${failures[0].engine}) — stopped after ${scored} of ${planned} tests`
    )));
    for (const f of failures) {
      console.log(chalk.red(`    ${f.category} / ${f.group} / ${f.name}`));
      for (const attempt of f.attempts) {
        console.log(chalk.gray(`      attempt ${attempt.attempt}: ${JSON.stringify(attempt.error).slice(0, 300)}`));
      }
    }
    console.log();
  }

  const errorFile = `${experimentResultsName}_errors.json`;
  fs.writeFileSync(errorFile, JSON.stringify({ failed: failedTests }, null, 2));

  const finished = Object.keys(tests).filter(name => !stoppedEngineConfigs.has(name));
  if (finished.length > 0)
    console.log(chalk.green(`Ran to completion: ${finished.join(", ")}`));
  console.log(chalk.yellow(`${completed} completed test(s) kept in ${experimentResultsName}${inProgressFileSuffix}`));
  console.log(chalk.yellow(`Full error detail written to ${errorFile}`));
  console.log(chalk.yellow(`Resume with: npm run evals -- -e ${argv.experiment}`));
  console.log();
  process.exit(1);
}

const results = new dataForge.DataFrame({ values: responses });


// write the full results to json file
fs.writeFileSync(
  `${experimentResultsName}_full_results.json`,
  JSON.stringify({ results: responses }, null, 2)
);
// force: nothing was appended if every result came from the resume cache, and an ENOENT
// here would throw away a completed run at the last step.
fs.rmSync(`${experimentResultsName}${inProgressFileSuffix}`, { force: true });
// An errors file from the run this one resumed is now answered and would otherwise sit
// next to the results implying failures that no longer exist.
fs.rmSync(`${experimentResultsName}_errors.json`, { force: true });

// Nothing to score. Not the error path (that exits above with progress preserved) — this
// is an experiment whose categories selected no tests at all. The summary tables pivot
// over the results and throw on an empty frame, which would bury the real problem.
if (responses.length === 0) {
  console.error(chalk.red(chalk.bold("No test produced a result — nothing to summarise.")));
  process.exit(1);
}

const engineFailureTypes = [];
results.forEach((result) => {
  if (Object.keys(result["failureSummary"]).length > 1) {
    engineFailureTypes.push({
      engineConfigName: result["engineConfigName"],
      failureType: `${result["category"]} - Multiple kinds of failures`,
      id: engineFailureTypes.length,
    });
  } else if (Object.keys(result["failureSummary"]).length == 1) {
    engineFailureTypes.push({
      engineConfigName: result["engineConfigName"],
      failureType: `${result["category"]} - ${
        Object.keys(result["failureSummary"])[0]
      }`,
      id: engineFailureTypes.length,
    });
  }
});
fs.writeFileSync(
  `${experimentResultsName}_failure_summary.csv`,
  await pivotAndUnstack(
    new dataForge.DataFrame({ values: engineFailureTypes }),
    "engineConfigName",
    "failureType",
    "id",
    (v) => v.count()
  ).toCSV()
);

// Cost per engine config. Only originator rows are summed — a sibling reusing a cached
// generation carries that generation's full cost on its own row for visibility, but
// adding it here would bill one engine call once per sibling.
const costByEngineConfig = {};
results.forEach((result) => {
  const cost = result["cost"];
  if (!cost || cost.reusedGeneration) return;
  const entry = (costByEngineConfig[result["engineConfigName"]] ??= {
    generations: 0, llmCalls: 0, unpricedCalls: 0, total: 0,
  });
  entry.generations += 1;
  entry.llmCalls += cost.calls;
  entry.unpricedCalls += cost.unpricedCalls;
  entry.total += cost.total;
});

const costRows = Object.entries(costByEngineConfig).map(([engineConfigName, e]) => ({
  engineConfigName,
  generations: e.generations,
  llmCalls: e.llmCalls,
  "cost ($)": e.total.toFixed(4),
  "$/generation": (e.total / (e.generations || 1)).toFixed(4),
  // Loud rather than absent: a non-zero count means the cost column understates.
  "unpriced calls": e.unpricedCalls,
}));

if (costRows.length > 0) {
  const grandTotal = Object.values(costByEngineConfig).reduce((a, e) => a + e.total, 0);
  const unpriced = Object.values(costByEngineConfig).reduce((a, e) => a + e.unpricedCalls, 0);
  console.log();
  console.log(chalk.blue("Cost:"));
  const costFrame = new dataForge.DataFrame({ values: costRows });
  printTable(costFrame);
  console.log(chalk.bold(`Total: $${grandTotal.toFixed(4)}`));
  if (unpriced > 0) {
    console.log(chalk.yellow(
      `Warning: ${unpriced} LLM call(s) used a model with no pricing.js entry — the totals above are a lower bound.`
    ));
  }
  console.log();
  fs.writeFileSync(`${experimentResultsName}_cost.csv`, await costFrame.toCSV());
}

const summary = pivotAndUnstack(
  results.withSeries({
    pass: (df) => df.select((row) => (row["pass"] ? 1 : 0)),
  }),
  "engineConfigName",
  "category",
  "pass",
  (values) => values.average()
);
printTable(summary);
fs.writeFileSync(`${experimentResultsName}_summary.csv`, await summary.toCSV());

console.log(chalk.blue(`Wrote result and summaries to various ${chalk.bold(experimentResultsName)} files`));

// The run is over: stop every app this run launched.
stopApps();
