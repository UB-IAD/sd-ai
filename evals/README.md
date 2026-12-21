# Evals
CLI (command line interface) app that measures an AI assistant for System Dynamics modeling against the BEAMS benchmarks. It lives in the sd-ai project, but it does not depend on sd-ai at run time: it measures sd-ai's own engines and agents, or any other application, the same way, through one small HTTP protocol (see "Systems Under Test: the App Protocol").

# Goals
- provide a single executable source of truth that answers the question: how good is this engine, agent or application?
- translate benchmarks outlined by [BEAMS](https://www.buffalo.edu/ai-data-science/research/beams.html) into executable code
- allow engine creators to rapidly retest with detailed feedback (see `careful.json`)
- provide summary outputs that are useful in a variety of contexts (e.g. industry papers, leaderboards, regression tests, etc)

# Getting Started
- execute evals with `npm run evals -- -e evals/experiments/careful.json`, this will do 2 things:
    - allow you to first review the engines, tests and configuration that evals intends to run
    - execute the tests, creating several results files in top-level project directory 
- everything is configured in the required (`-e`) experiment json file defined in `evals/experiments/`
- an `experiment.json` runs all specified test categories against all specified engine configurations
- an engine config is one system under test: which `engine`, where to reach it (`launch` or `url`;
  neither, for one of sd-ai's own engines), the `additionalParameters` it is given, and its rate
  `limits`. A typical sd-ai config:

```json
"quantitative-claude-sonnet-5-5": {
    "engine": "quantitative",
    "additionalParameters": { "underlyingModel": "claude-sonnet-5-5" },
    "limits": { "baselineTokenUsage": 10000 }
}
```

- and one for an application you started yourself (see "Running against an application"), in an
  experiment file with `"sequential": true` at its top level:

```json
"your-app-default-assistant": {
    "engine": "your-app",
    "url": "http://127.0.0.1:7777",
    "costReportPort": 7790,
    "additionalParameters": { "mode": "sfd" },
    "limits": { "requestsPerMinute": 2 }
}
```

- `engine` names the system on the leaderboard and, for sd-ai, which engine the bridge serves
- several experiments are included; feel free to add your own too
    - `leaderboardCLD.json`, `leaderboardSFD.json` and `leaderboardDiscuss.json` run every applicable engine (often with several underlying LLMs) against every test of their board
        - **warning** this can be quite expensive, $50+ for a single execution
    - `leaderboardAgentBuild.json`, `leaderboardAgentDiscuss.json` and `leaderboardAgentConverse.json` together run the whole agent suite (see "Agent Evals" below) for Merlin and Socrates on Claude Sonnet 5.5 and Opus 5.5
        - **warning** one pass of all three is very roughly $600–1,150
    - `careful.json` is an example of using evals for testing and development
        - `verbose: true` removes the progress bar in favor of detailed output
        - `sequential: true` runs only a single test at a time
        - `categoryName: [ "specificGroupsOnly" ]` specifies specific groups rather than run all tests in a category

# Systems Under Test: the App Protocol
- the harness never imports an engine or an agent. It talks to every system under test, sd-ai's own
  included, through two HTTP endpoints the system serves: `POST /message` (one user message in,
  the assistant's reply and its sd-json model out) and `POST /end`. The full contract, written for
  application vendors, is `evals/protocol/SPEC.md`
- an engine config names where its app is:
    - `launch`: a command the harness runs before the config's tests and stops after the run.
      `{port}` is replaced by a free port and the app is reached at `http://127.0.0.1:{port}`. The
      command runs from the folder holding `evals/`
    - or `url`: an app someone already started (another vendor's application, say)
- sd-ai's engines are served by `evals/bridges/sd-ai/server.js`: a config that names an `engine` and
  neither `launch` nor `url` is launched with
  `node evals/bridges/sd-ai/server.js --port {port} --engine <engine>`. Plain engines get
  one `generate` per message; the `test-agent-*` engines hold an agent session per protocol session
- the conversation itself (first message, fixed `turns`, the scripted user, the single correction
  for a build that ends empty) is the harness's, in `evals/conversation.js`, so every system is held
  to the same conversation. `correctEmptyModel: true` on a config turns that correction on. Only sd-ai's
  `test-agent-*` configs set it, as they always have; its wording names sd-ai's tools, so other
  applications' configs leave it off
- `turnTimeoutMs` on a config caps one turn (default 60 minutes)
- a launched app's output goes to `<id>_<experiment>_<config>_app.log` next to the run files, never the console
- what reaches the app on a session's first message is `setup`: the starting `model` (sd-json, or
  `null`), the test's and config's merged `additionalParameters` as `parameters` (minus `turns` and
  `userScript`, which the harness drives; the scripted user's fact bank never leaves the harness),
  `mode`, and `userPresent` (true for conversations)
- every attachment reaches the app with an `id` (`eval-file-1`, …); the "read an uploaded document"
  check looks for that id, the attachment's absolute path or its file name in a read tool's
  arguments (the response records the attachments as `attachments`)
- the response graders receive is built by the harness the same way for every app: `model`,
  `supportingInfo.explanation` and `output.textContent` (both the agent's text, all turns joined),
  `toolLog` (when the app reports tool calls; the analysis service's calls are added to it),
  `transcript` and `snapshots` (conversations), and `about` (when the app says what it is)
- check an application's implementation, without grading anything:
  `node evals/protocol/conformance.js http://127.0.0.1:7777`
- `evals/bridges/` is the only part of `evals/` allowed to import sd-ai; `tests/evals/decoupling.test.js`
  enforces it, and lists the few shared library files the rest may use. When the evals become their
  own project, that list is what comes along, and `evals/bridges/sd-ai` stays with sd-ai

## Layout
- `run.js`: the harness. Loads an experiment, starts its apps, holds every test's conversation,
  grades it, writes the results
- `conversation.js`: the turn loop every system is held to
- `protocol/`: `SPEC.md` (the contract for vendors), `sd-json.schema.json` (the model format),
  `client.js` (the harness's side), `launch.js` (starting and stopping `launch` apps),
  `costListener.js` (cost reported by an AI service an app uses), `analysisService.js` (the
  analysis tools served to apps), `conformance.js` (checks an implementation)
- `bridges/sd-ai/`: sd-ai's side of the protocol: `server.js` and, for agents, `agentSession.js`
  (the stand-in client: model echo, simulation, feedback, analysis tools, uploads, unit checking)
- `categories/`, `utilities/`, `floors/`, `experiments/`, `results/`: tests, grading helpers,
  null-agent floors, experiment files, published leaderboards

## Running against an application
- start the application with its protocol server listening, then point a config's `url` at it
- run `node evals/protocol/conformance.js <url>` once before a real run. It holds three short
  sessions (a two-message causal loop diagram, a stock-and-flow model that must come back intact
  and simulate, a discussion that must leave the model unchanged), checks the error shape and
  `/end`, and grades nothing. A JSON object after the URL is merged into the sessions'
  `parameters`, for an app whose parameters choose its assistant
- whatever an app takes in `additionalParameters` (which assistant, which model) is the app's own
  and reaches it unchanged as `setup.parameters`; the app's vendor documents them
- an app that holds one session at a time sets `"maxConcurrentSessions": 1` on its config; the
  config's other tests wait for the session to end. `"sequential": true` at the top level of the
  experiment file (an experiment setting) runs one test at a time across every config instead
- `turnTimeoutMs` on a config (default one hour) is the only limit on how long a turn may take;
  when it runs out the harness closes the connection and the app must abandon the turn
- an app answers a failure that belongs to one test with `{"error": "…", "scope": "test"}`: the
  test is scored as failed and the run carries on. Any other error is retried up to 3 times, then
  stops the config for a resume
- attachments are absolute paths on the harness's machine, so the app must run on the same machine
  (or see the same filesystem)
- nobody is at the keyboard during a run, so an app should run its assistant unattended: no dialog
  or question may wait on a person. With `userPresent: false` it decides for itself; with `true` the
  harness's scripted user answers
- **cost.** An app reports what each turn spent in the response's `cost`; that is the primary way.
  The listener below is an optional local convenience for an AI service on the same machine that
  already reports each call's usage
- **cost from an AI service.** Many applications do not make their LLM calls themselves: an AI
  service does, and the application never sees a price. When that service reports each call it
  makes, the harness can collect those reports itself and charge them to the turn they arrived in:
    - `costReportPort` on a config starts a listener on `http://127.0.0.1:<port>/` for the run.
      Configs naming the same port share it
    - start the service with its call reporting aimed there. For sd-ai that is
      `TOKEN_REPORTER_URL=http://127.0.0.1:<port>/` in its environment; in a `launch` command,
      `{costUrl}` stands for the listener's address
    - every call the service reports between a message being sent and its answer (plus a short
      settle for reports still in flight) is that turn's, so the experiment must be
      `"sequential": true`; the harness refuses to run otherwise
    - what the listener hears is added to the `cost` the app reports itself (e.g. an assistant that
      reports its own spend), so an app reports only what the service does not
    - the harness removes `TOKEN_REPORTER_URL` from its own environment at startup, so its own
      judge and scripted-user calls are never reported to its listener

## Adding another application
- implement `POST /message` and `POST /end` as `evals/protocol/SPEC.md` describes, producing sd-json
- check it with `conformance.js`, then add an engine config with its `url` (or a `launch` command)

# Evals Structure
- all tests are located in the `categories/` folder and have 3 layers:
    - **category**: high-level capability we want to measure e.g. bias, causal reasoning, bias, safety, etc
    - **group**: a collection of tests
    - **test**: specific definition with expected result and breakdown of failures
- all `categories/$category.js` files must export: 
    - a `groups` object that maps group names to a list of tests
    - an `evaluate` function that takes in the relationships generated by running a test and compares those against the `expectations` for the test
        - it returns a simple list of `failure` objects where each failure must have a `type` and can optionally include details as well 
    - a `description` function returning a paragraph saying what capability the category measures
    - a `methodology` function returning `{ howItWorks, criteria, scoring }`, which is what the
      documentation site renders on every test page:
        - `howItWorks` is a list of paragraphs: how the tests are constructed, what the engine is
          given, and how the answer is inspected
        - `criteria` is one `{ name, description }` per check, where `name` is the exact failure
          `type` your `evaluate` emits when the check does not hold — so a failure in a results
          file can be carried straight back to the rule that produced it
        - `scoring` says how those checks combine: which are fatal, which are reported per item,
          and anything a reader would otherwise get wrong about the verdict
        - it lives beside `evaluate` on purpose. A category whose grading changes and whose
          `methodology` does not is a site that lies about how it scores, and that is much easier
          to notice in the same file than in the frontend
    - optionally a `link` function returning a URL to read more (a paper, usually)
    - agent categories add a `role` to their methodology (see "Agent Evals"); the site shows it
      on every test page
- all `tests` must have a `name`, `prompt`, and `expectations` object:
    - `additionalParameters` can be specified if, for example, you have a `problemStatement` you wish to give the system under test; they reach the app in `setup.parameters`
    - `expectations` is an object you can put anything in we just hold on to it then pass it back to your `evaluate` function later

# Agent Evals
The `agent` leaderboard holds 24 categories that test an **agent** (Merlin, Athena, Socrates,
Themis) working through a whole session, rather than one engine call. The documentation site's
"How the agent evals work" page (`#/evals/agents`) explains them in full; this is the summary a
contributor needs.

## How a test runs
- every test is a conversation over the app protocol; sd-ai's agents answer it through
  `evals/bridges/sd-ai/agentSession.js`, via one of three harness engines:
    - `test-agent-build`: the agent must leave a model in the session
    - `test-agent-discuss`: an answer in text is enough
    - `test-agent-converse`: a multi-turn conversation, with fixed follow-up `turns` or a scripted user
- an experiment file runs one engine, so the agent board is fed by three experiment files that share
  their engine config names; `evals:collect` merges on that name, so each agent/model pair becomes
  one row on the board
- the response a category's `evaluate` receives carries the final `model`, the agent's text, the
  `toolLog` (every tool call, in order, with its arguments) and, for conversations, the `transcript`
  and a model `snapshot` after every agent turn. Graders read what the agent did, not what it says it did
- eval-only `additionalParameters`, all off unless a test sets them:
    - `attachments`: files uploaded into the session through the real upload pipeline
    - `analysisTools`: `run_scenario`, `run_sensitivity`, `load_calibration_data`,
      `run_calibration` and `run_optimization`, from `evals/utilities/analysisTools.js`
    - `calibrationData`: the history `load_calibration_data` returns
    - `unitChecking`: the deterministic unit checker's warnings on every model echo
    - `turns`, `userScript`: follow-up turns, or a scripted user (`evals/utilities/scriptedUser.js`)
      who answers only the topics a judge says were asked about, from a fixed fact bank

## What the categories are built on
- **hidden scenarios** (`evals/utilities/scenarios/`): small working models the agent never sees,
  with a plain-language account, mechanisms that can be switched off (ablation decides which
  matter), goals, candidate policies and, for some, rival stakeholder variants. Every answer key
  comes from simulating them
- hand-written models with planted errors, seeded gibberish-named causal loop diagrams, and small
  document corpora for the categories that do not use scenarios

## Groups: dev, held out, hard
- `<group>`: dev tests, on material the grader was developed against
- `<group>HeldOut`: tests on material written after the grader was frozen and never used to tune it.
  The split is applied by `evals/utilities/heldOut.js`; every test also carries `heldOut: true|false`
- `<group>Hard`, `<group>Hard2`: the same task with a difficulty lever applied by rule (never chosen by
  which cases an agent failed), each with its own `HeldOut` half
- each category's grader is frozen before its held-out material is first run. A grader fault found by a
  held-out run is not fixed in place: that material moves to dev instead.
  `tests/evals/freezeSnapshot.test.js` fails if any frozen test changes

## Roles, floors and contract tests
- each agent category is a **regression guard** (correctness a good agent should always pass) or
  **discriminating** (a judgement skill whose held-out hard group must leave headroom), set in
  `evals/utilities/categoryRoles.js`
- **floors**: `evals/floors/` runs three null agents (silent, always-assertive, always-noncommittal)
  through every agent category's grader; each methodology states what they score
- **contract test** (`tests/evals/contract.test.js`), the same for every agent category: every test
  has a unique name, a prompt and expectations; no null agent passes half the held-out tests or does
  clearly better on held-out than on dev; and no closed-answer judge field lets a constant answer pass
  more than half of the held-out tests that read it. The checks that need a category's own knowledge (its
  reference answers pass, a planted model really differs from the correct one) live in that
  category's own test file. Frozen groups that predate that check are recorded in
  `tests/evals/fixtures/closedFieldBaseline.json`; their scores should be read beside the
  constant-answer rate

## Running them
- smoke-test a category on one cheap config before any full run; a full pass of the agent suite is
  `npm run evals -- -e evals/experiments/leaderboardAgent<Build|Discuss|Converse>.json` for each of
  the three files, then `npm run evals:collect -- --leaderboard agent --generation <id> <run files>`
- the agent's model is chosen by `intelligence` from `config.agentIntelligence`; for Anthropic that
  ladder has Sonnet 5.5 (`standard`), Opus 5.5 (`high`) and Fable 5.2 (`maximum`), so there is no
  way to run the agent itself on Haiku. `toolModels` sets the engine tools' models separately

# Individual-Based Model Evals
Four categories test applications that build **agent-based models** (`mode: "abm"`; `des` is
reserved for discrete-event models later) on their own `abm` leaderboard: `abmTranslation`
(build from a complete specification), `abmFormulation` (the rules that are easy to get wrong;
hard groups state them only by what they mean), `abmErrorFixing` (find a planted error against the
specification, leave a correct model alone) and `abmFromSFD` (the individual-level version of a
stock-and-flow model; the hard group needs Erlang-distributed stays for `DELAY3`).

## The application runs its own model
- the harness never reads or runs a candidate model, so any language, library or engine qualifies.
  Prompts name what the model must expose (parameters, outputs over time, per-individual states)
  and never a tool
- after the conversation and before `/end`, the harness asks the app for runs through `POST /run`
  (seed, stop time, report interval, parameter values; see `protocol/SPEC.md`). Each category
  exports `runPlan(expectations)`; `utilities/individualModels/runPlan.js` makes the calls and
  records the answers as `response.runs`, so grading and regrading read recorded numbers only
- the app reports in each turn's `interface` which of the prompt's names the model binds, and may
  return the model's own `files` for the record (never graded)
- `abmErrorFixing` starts from a model in a format: `setup.files`, one variant per format
  (`python`, `r`) in `categories/abmData/starting/`. A config's `startingFormats` lists the formats
  its app opens; a test with none of them is left out of that config's run and score (the run says
  which), not failed
- a vendor's experiment file lives with the vendor and is run with
  `npm run evals -- -e <absolute path>`; `experiments/abmExample.json` is the generic shape

## Grading
- `utilities/individualModels/grade.js`, shared by the four categories: the interface binds every
  name; runs succeed; a seed reproduces its run; parameters take effect; runs vary where the
  reference does; the individuals add up to the aggregate outputs; and every checked statistic
  (mean over seeds of a final value, peak, time of peak, value at a time, or mean) is within a band
  of the reference
- references are the harness's own, in plain Python (`utilities/individualModels/reference/`), run
  for 100 seeds at every setting into `categories/abmData/keys.json`; for `abmFromSFD` the key is
  the stock-and-flow model simulated at a fine step (`sfdKeys.json`). Rebuild both after changing
  a reference, a mechanic or an SFD: `node evals/categories/abmData/buildKeys.js` (about a minute)
- every formulation trap and planted bug has a reference variant (or starting model) that the
  category's unit test runs through the grader and requires to fail; clean variants must pass. The
  error-fixing tests run every starting model in every format (needs python3 and Rscript with
  jsonlite), under `SDAI_SIM_TESTS=on`
- frozen in `tests/evals/abmFreeze.test.js` (2026-12-16), before any held-out material was run

# Simulation
- every simulation, by graders and by the agent's own `run_model` and analysis tools, goes through
  `evals/utilities/simulator/PySDSimulator.js`, which works around PySD gaps without changing PySD:
  bare `PI`, Runge-Kutta models run with Euler at a finer step, modules flattened, and lookups with
  unevenly spaced x points resampled onto an even grid (PySD otherwise ignores `<xpts>`). PySD also
  ignores `type="extrapolate"` on lookups; that is not worked around
- results are cached on disk in `evals/.simcache` (git-ignored), keyed on the XMILE, the variables
  asked for and the simulator's own source, so a change to the wrapper or the Python side misses the
  cache. `SDAI_SIM_CACHE=off` bypasses it; delete the folder after upgrading the Python environment

# Caching Engine Responses
- evals can get expensive, run slowly, and crash unexpectedly, so we cache each test result to prevent data loss if you `ctrl+c` or encounter an error
- the cache is a simple local `_in_progress.jsonl` file
    - JSONL is a format where each line is a JSON object, unlike traditional JSON where the entire file must be a valid JSON object or list

## Reusing Full Results in New Experiment Runs
- the main trick is to convert the `full_results.json` into an `in_progress.jsonl`
- this allows you to reuse already completed tests from experiments and create new combinations without fully rerunning the tests. Examples include:
    - appending to previous results, such as adding a new test category to a leaderboard without rerunning old tests
    - merging several methodically generated `careful` results into a larger result set
    - filtering down an experiment that ran many parameter combinations or LLMs to just the best or most interesting results
- the easiest method is with the CLI JSON processing tool [JQ](https://jqlang.org/):
    - `gunzip -c evals/results/leaderboard_cld_full_results.json.gz | jq -c '.results[]' > 123_careful_in_progress.jsonl`
        - Replace `careful` with the name of the experiment you plan to run.
        - Replace `123` with any 3-character experiment ID of your choice.
        - the published leaderboards are gzipped, hence the `gunzip -c`; the
          `full_results.json` a run drops in the project root is plain JSON and needs none


# Leaderboard Generations
- there is **one results file per leaderboard** — `evals/results/leaderboard_<board>_full_results.json.gz`
  for `cld`, `sfd`, `discussion` and `agent` — holding exactly one current result per test. The
  `agent` file is created by the first `evals:collect` into it
- the benchmark itself changes (categories added, buggy tests fixed), so results are tagged with the
  generation of the benchmark that produced them. Generations are declared in
  `evals/leaderboardGenerations.js`:
    - `v1` — the original benchmark. Rows predating generations have **no** `generation` field at all,
      and that absence *is* v1, which is why adding generations rewrote none of the existing results
    - `v2` — Anthropic line-up plus the Merlin agent, with per-test cost recorded
- **a newer result replaces the older one for the same test.** Re-running a test under v2 supersedes
  its v1 row rather than sitting beside it — the newer measurement is simply the better one. The tag
  records which generation each surviving row came from
- so a leaderboard is normally a **mix**: engines re-run under v2 carry v2 numbers, the rest still
  carry v1 numbers, and the site's Results column shows which is which per engine
- a generation may carry a `caveat`, shown on the site above the table whenever any of its results are
  still present. v1 has one: some of its evals had bugs that depressed engine scores
- `GET /api/v1/leaderboard/:mode` serves the whole file; `?generation=v2` narrows the rows to the ones
  measured under that generation

## How the files are stored
- the published boards are **gzipped** (`.json.gz`). They only ever grow — every round of every
  engine accumulates into them — and uncompressed the discussion board was already ~47 MB, heading
  for GitHub's 100 MB per-file hard limit. Gzipped, the three of them are ~19 MB instead of ~95 MB
- **run files are not compressed.** `<id>_<experiment>_full_results.json` in the project root is one
  execution, is read by hand and with `jq`, and is thrown away — only the accumulating published
  boards under `evals/results/` are gzipped
- `evals/leaderboardFile.js` is the only code that knows this. It exports
  `leaderboardResultsPath(mode)`, `readLeaderboardFile(path)` and `writeLeaderboardFile(path, data)`,
  and the three readers — `evals/collect.js`, `routes/v1/leaderboard.js` and
  `frontend/scripts/generateData.mjs` — all go through it. Nothing downstream changes: the API still
  serves plain JSON and the site still builds the same `leaderboards.json`
- to look at one by hand: `gunzip -c evals/results/leaderboard_sfd_full_results.json.gz | jq ...`

## Publishing results with `evals:collect`
`npm run evals` writes `<id>_<experiment>_full_results.json` into the project root — that is one
execution. A leaderboard is the accumulation of many, so fold each run in with:

```
npm run evals:collect -- --leaderboard sfd --generation v2 xnt_anthropicSFD_full_results.json
```

- **appends** rows the leaderboard doesn't have, and **replaces** rows it does, matching on
  (engine config, category, group, test name). Generation is deliberately not part of that match, which
  is what makes a v2 result supersede its v1 predecessor
- rerunning one engine config, or backfilling one new category, is therefore safe against a published
  file: everything the run didn't cover keeps whatever result it already had
- `--replace-configs` first drops every existing row for each engine config in the run, whatever
  generation produced it. Use it when the rerun is the whole truth for those configs — a config that
  dropped a category would otherwise keep stale rows for it, which an append/replace cannot detect
- `--dry-run` reports the change and writes nothing; `--yes` skips the confirmation prompt
- accepts several run files at once
- the summary it prints breaks each config down by generation (`v1:43 v2:3`), so it is easy to see what
  is still on old numbers
- reads the run file as plain JSON and writes the board back gzipped, so the only way to publish
  into a board is through this command — hand-editing a `.json.gz` is not a thing anyone will do
  by accident
- afterwards, rebuild the site data: `cd frontend && npm run generate`

## Starting a new generation
1. add an entry to `LEADERBOARD_GENERATIONS` in `evals/leaderboardGenerations.js`
2. run the experiments
3. `npm run evals:collect -- --leaderboard <board> --generation <id> <run file>` for each
4. `cd frontend && npm run generate` — the new generation appears automatically and the older
   ones are unchanged

# Errors and Retries
- a provider 503/429/timeout says nothing about the engine under test, so an errored generation is
  never scored as a failure — it is retried up to **3 times** (4 attempts total) with exponential
  backoff (2s, 4s, 8s)
- **the backoff holds the whole engine config, not just the failing test.** Its sibling tests are
  pointed at the same provider, so backing one test off while the other thirty keep calling at full
  rate is what turns a single 429 into a wave of them. Concurrent failures extend the hold rather
  than shorten it, and other engine configs keep running at full speed throughout
- if a test still fails after every attempt, **that engine config stops**. It does not drop the test
  and carry on: a leaderboard missing a test scores that engine over a smaller set than the others,
  which is a silently wrong number rather than an obviously absent one
- **the stop is scoped to the engine config that failed.** One provider being down says nothing
  about the others, so every other config runs to completion and the resume has far less to redo.
  A stopped config's bar reads `[STOPPED - resume to finish]` rather than `[Done]` — the bar counts
  skipped tests as progress, so it still ends at 100% either way
- on stopping:
    - every completed test stays in `<experiment>_in_progress.jsonl`
    - **no** `full_results.json` or summary is written — there is nothing publishable yet, even
      though the unaffected configs finished
    - the failing tests are printed for review, grouped by engine config, with every attempt's error
      and how many of that config's tests actually scored
    - the configs that ran to completion are named too, so it is clear what the stop cost you
    - the same detail is written to `<experiment>_errors.json`
    - the process exits non-zero, so a calling script stops rather than publishing a partial board
- **resume by re-running the same experiment.** It picks up the in-progress file, reuses everything
  already completed, and only re-attempts what is missing:

```
npm run evals -- -e evals/experiments/anthropicSFD.json
```

- tests already in flight when the stop is triggered are allowed to finish — they are paid for
  either way, and completing them leaves the resume less to redo. Tests of that same config still
  queued behind its rate limiter are skipped without spending; other configs are untouched
- a test's recorded `cost` covers **every** attempt, including failed ones, and carries
  `failedAttempts` when there were any
- an engine that throws instead of returning `{err}` is treated the same way, rather than taking down
  the whole run
- an app that cannot be reached, answers with an error, breaks the protocol (no `reply` or no sd-json
  `model`) or takes longer than `turnTimeoutMs` on one turn produces an errored generation too, and
  goes through the same retries. The sd-ai bridge stops an agent turn the harness has given up on,
  so a retry does not pay for the abandoned turn as well
- a successful run clears both the in-progress file and any `_errors.json` left by the run it resumed

# Cost
- every test records what it cost to produce its answer, in `cost` on each result row:
    - `total`: USD for the generation behind this test
    - `calls`: how many LLM calls went into it
    - `byModel`: the same broken down per `provider/model`
    - `unpricedCalls`: calls we could not price — non-zero means `total` is a lower bound
    - `reusedGeneration`: true when this test reused a sibling's cached generation (see "Caching Engine Responses")
- the figure is the **whole** price of the response, however deep the work went:
    - a plain engine's own LLM call
    - an agent engine's conversation turns **plus** every engine it drives through a tool
    - the harness's own calls during the test (the scripted user's router), also kept apart in
      `cost.harness` (same shape) when there were any
- an app reports each turn's cost in its response (the sd-ai bridge measures it with
  `utilities/costAccounting.js`); a turn that reports none counts as an unpriced call, so the total
  is marked as a lower bound. A config with `costReportPort` also charges each turn what its
  app's AI service reported (see "Running against an application")
- a per-engine-config table prints at the end of a run and is written to `<experiment>_cost.csv`
- `verbose: 2` prints the cost of each test as it finishes

## How totals are computed
- only the test that actually triggered a generation counts toward a total; siblings that
  reused it still show that generation's full cost on their own row, for visibility
- summing `cost.total` across **all** rows therefore over-counts — filter to
  `reusedGeneration === false` first, which is what the summary table and the website do

## Pitfalls
- a model missing from `pricing.js` does not fail loudly in the total: `getPricing` falls back to
  that provider's default rates (with a loud log line) and the cost comes out approximate
- `unpricedCalls` only counts calls with no price at all, which in practice means an OpenRouter
  response that carried no `usage.cost`
- results produced before cost tracking have no `cost` field; the website renders those as `—`
  rather than `$0.00`

# Managing Rate Limits 
- many engines run via 3rd-party LLM providers who are aggressive about rate limiting
- we allow 3 parameters in `limits` for slowing the execution of evals for a given engine config:
    - `tokensPerMinute`: total number of tokens (input + output + reasoning) across all requests to an engine config in a 1 minute period
    - `requestsPerMinute`: number of tests started against an engine config in a 1 minute period (a multi-turn test counts once)
    - `baselineTokenUsage`: a fixed constant to be added to the total number of tokens in the (prompt + current model + additional parameters)
        - this is used to account for the fact that we can't reliably determine at test time:
            - How many additional input tokens will be used by a specific engine
            - How many output tokens will come back
            - How many reasoning tokens the LLM will use
- default values should be safe for default/advanced engine using OpenAI Tier 1 non-reasoning models. For anything else, consider "Configuration Recommendations" below.

## Configuration Recommendations 
- limits specified in `leaderboardCLD.json` experiment should be a good starting place to see what you might need to add for a given LLM provider
- `tokensPerMinute` and `requestsPerMinute` are easy to find from:
    - https://platform.openai.com/settings/organization/limits
    - https://ai.google.dev/gemini-api/docs/rate-limits
- `baselineTokenUsage` requires some science though
    - we recommend adding a line to your engine's generate function that prints the total number of tokens used and comparing that to
    - the "Starting test:" token count printed in `verbose: true` mode
 
## Pitfalls
- limits are implemented at engine config level, not the `underlyingModel` level:
    - 3 engine configs pointing to same `underlyingModel` is 3x more requests to a specific LLM endpoint than expected
- limits aren't maintained between evals runs, so you can accidentally get into trouble by stopping and starting evals multiple times within a minute
- limits don't manage requests or tokens per day, which is another common rate limiting strategy implemented by LLM vendors
- limits don't currently implement:
    - ability to have an engine make multiple LLM calls per generate safely
    - a way to specify if prompt and background are used/included more than once in calls made to LLM provider
    - inclusion of currentModel
