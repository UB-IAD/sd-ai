# The BEAMS app protocol

This is how the BEAMS evals talk to a system under test. Implement these two HTTP endpoints, and every BEAMS test can run against your application's AI assistant:
- every causal-loop, stock-and-flow and discussion test
- every agent test, including multi-turn conversations and a scripted user

sd-ai's own engines and agents use exactly the same protocol (`evals/bridges/sd-ai/server.js`). Your results are scored by the same graders and can sit on the same leaderboards.

Your application does all the application-specific work:
- turning its model into **sd-json** and back
- running its assistant
- reporting the tools the assistant used

The harness only sends messages and grades what comes back.

## Endpoints
Serve them on a local port. You choose how the port is set (a setting, a command-line flag, …). All bodies are JSON.

### `POST /message`
One user message. Answer when the assistant has finished its turn. Turns may take minutes; the harness waits up to the config's `turnTimeoutMs` (default 60 minutes), and nothing else limits how long a turn may take. When that time runs out, the harness closes the connection: **abandon the turn** (stop the assistant and make no further changes for it). The harness then ends the session with `/end` and retries the test in a new session.

```json
{
  "session": "3f0c…",
  "text": "Build a stock-and-flow model of …",
  "setup": {
    "mode": "sfd",
    "model": { "variables": [], "relationships": [] },
    "parameters": { "problemStatement": "…", "backgroundKnowledge": "…" },
    "userPresent": false
  }
}
```

- **`session`**: chosen by the harness. A session id you have not seen, with `setup`, starts a fresh document and a fresh conversation. Nothing carries over from another session. A session id you have not seen **without** `setup` is an error: answer it with the error response.
- **`setup`**: present only on a session's first message.
  - **`mode`**: what the test wants, or `null`.
    - `cld`: a causal loop diagram
    - `sfd`: a stock-and-flow model
    - `cld-discuss` / `sfd-discuss`: an answer in words about such a model. The model should come back unchanged
    - `abm`: an agent-based model, built in whatever language or engine your application uses (see [Individual-based models](#individual-based-models)). `des` (discrete-event models) is reserved for the same family
  - **`model`**: the starting model as sd-json (see [Model format](#model-format)), or `null` for an empty one.
  - **`parameters`**: everything else the test specifies, plus whatever the experiment's config adds. The keys you are likely to meet are listed in [Parameters](#parameters). Ignore what you do not support.
  - **`userPresent`**: `true` when the test is a conversation, meaning the harness will answer your assistant's questions. With `false`, nobody will answer: the assistant should decide and carry on rather than stop to ask.
  - **`analysis`**: present only when the test gives the assistant the harness's analysis tools (see [Analysis tools](#analysis-tools)).
  - **`files`**: present only when the test starts from a model in a given format (see [Individual-based models](#individual-based-models)): `[{ "path": "models/model.py", "format": "python", "content": "…" }]`. Put each file in the session's project at its `path` before the assistant starts.

**200 response:**

```json
{
  "reply": "Here is the model …",
  "model": { "variables": [ … ], "relationships": [ … ], "specs": { … } },
  "toolCalls": [ { "toolName": "run_model", "arguments": {}, "isError": false } ],
  "cost": { "total": 0.0123, "calls": 3, "unpricedCalls": 0, "byModel": { "provider/model-id": { "calls": 3, "cost": 0.0123, "unpricedCalls": 0 } } },
  "about": { "app": "Your App", "version": "1.2", "ai": "assistant name", "model": "model-id" }
}
```

| Field | Required | Meaning |
|---|---|---|
| `reply` | yes | The assistant's text for this turn, as plain text (no HTML) |
| `model` | yes | The whole model after this turn, as sd-json. Unchanged if the turn did not touch it |
| `toolCalls` | no | The tools the assistant called this turn, in order. Process checks read these (see [Tool calls](#tool-calls)) |
| `cost` | no | What this turn spent, in USD. **This is how to report cost** (see [Cost](#cost)). `total` is the figure that matters; `byModel` keys are `"<provider>/<model id>"` and name what ran |
| `about` | no | What answered, recorded with every result: `app`, `version`, `ai` (free text) and `model` (the model id, or a list of ids, that answered; the leaderboard shows it) |
| `interface` | individual-based modes | Which of the names the prompt gave the model exposes: `{ "parameters": [...], "outputs": [...], "individualStates": [...] }` (names, or objects with a `name`) |
| `files` | no | The model's own files after this turn, `[{ "path", "content" }]` (base64 for a binary file), kept with the result for audit and never graded. Keep it under a few MB |

**Error response:** any non-200 status with

```json
{ "error": "…", "scope": "test", "cost": { … } }
```

- **`error`** (required): what went wrong, recorded with the result.
- **`scope`** (optional):
  - `"test"`: the failure belongs to this test alone (the assistant could not do this task, the model it produced cannot be read, …). The test is scored as failed with this error, it is not retried, and the run carries on.
  - absent: the failure is about the application or its AI service (down, overloaded, out of credit). The harness retries the test up to 3 times (4 attempts in all) with backoff. If every attempt fails it stops that config, keeping what is done so the run can be resumed.
- **`cost`** (optional): include it if the failed turn spent anything.

### `POST /run`
Individual-based modes only. After the conversation and before `/end`, the harness asks for the runs it grades: one request per run, one at a time.

```json
{ "session": "3f0c…", "seed": 1, "stopTime": 40, "reportInterval": 1, "parameters": { "contacts_per_day": 3 }, "individuals": true }
```

Run the session's **current** model once, with all randomness drawn from `seed`, the named parameters set to the values given (the rest at the model's own values), from time 0 to `stopTime`. Change nothing in the model. **200 response:**

```json
{
  "outputs": { "unaware_zibs": [295, 292, 290, …], "telling_zibs": [5, 6, 7, …] },
  "individuals": [ { "id": 0, "mood": "unaware" }, { "id": 1, "mood": "telling" } ]
}
```

- **`outputs`**: every output the prompt named, as a list of numbers at times 0, `reportInterval`, 2 × `reportInterval`, …, `stopTime`.
- **`individuals`**: when the request has `"individuals": true`, every individual alive at `stopTime`, each with an `id` and the per-individual states the prompt named. The grader checks that they add up to the outputs.
- The same seed and parameters must give the same answer every time.

A model that cannot run, or an answer that breaks this shape, belongs to the test: answer with the error response and `"scope": "test"`. The harness records it and asks for no further runs in that session. Any other error is retried like a failed turn. `turnTimeoutMs` applies to each run.

### `POST /end`

```json
{ "session": "3f0c…" }
```

The test is over. Discard the session (close the document without saving). Answer `200 {}`, also for a session you no longer hold.

## How a test unfolds
1. The test's prompt is the first `/message`, carrying `setup`.
2. Fixed follow-up messages, if the test has any, are sent one at a time.
3. A test with a scripted user then answers your assistant's questions from a fact bank. Questions about other things get a fixed "not sure" reply. The fact bank never reaches you.
4. If an experiment config sets `correctEmptyModel`, a build that ends with an empty model gets one extra message pointing that out. It exists for sd-ai's own agent configs and names sd-ai's tools (`get_current_model`, `update_model`), so other applications run without it.
5. Individual-based modes only: the `/run` requests the test's grader needs.
6. `/end`.

The harness sends one message at a time per session. It may run several sessions at once:
- `"maxConcurrentSessions": <n>` on a config holds at most `n` of that config's sessions open at once; the other tests wait. An application that can hold only one session sets `1`. Without it there is no limit beyond `requestsPerMinute`.
- `"sequential": true` at the top level of an experiment file (an experiment setting, not a config one) runs one test at a time across the whole experiment. A config using `costReportPort` needs it.

An application asked for more sessions than it can hold should answer the extra one with an error (no `scope`), and is then retried.

## Individual-based models
In the individual-based modes (`abm` now, `des` later) the harness never reads or runs your model. Your application builds the model in whatever language, library or engine it uses, and runs it itself when the harness sends `/run`. So:

- The prompt describes the model and ends with the names it must expose: its parameters, its outputs over time, and the states each individual carries. It never names a language or tool. Report which of those names your model binds in the turn's `interface`.
- `model` in a `/message` response may be `{ "variables": [] }`. A test that starts from a stock-and-flow model sends it as `setup.model`, and writes it out in the prompt as well.
- Tests that start from an existing model send it in `setup.files`, in a `format` your application opens. The formats an experiment config lists in `startingFormats` are the ones sent (`python`, `r`); a test whose starting model comes in none of them is left out of that config's run and score. A vendor can add variants in its own native format, keyed by a format name of its own.
- Grading uses only the recorded `/run` answers: many seeds at several parameter settings, compared with reference distributions. See the categories' methodology for the checks.

## Model format
The protocol exchanges models as **sd-json**. The JSON Schema is [`sd-json.schema.json`](sd-json.schema.json); fields it does not list are allowed and ignored.

- **`variables`**: each has
  - `name`
  - `type`: `stock`, `flow` or `variable` (a causal loop diagram may leave it out)
  - `equation`: a stock's initial value; a flow's or variable's equation. Equations name other variables by name, spaces and all (`grass * growth rate`)
  - stocks: `inflows` and `outflows`, the names of their flows
  - flows: `uniflow`. `true` means the flow can never be negative. **A flow without `uniflow` can go negative**, both in the starting models tests send you and in the models graders simulate. If your application defaults the other way, add `uniflow: false` to such flows on import, and write `uniflow` on every flow you return
  - `units`, `documentation`
  - `graphicalFunction`: a lookup, `{ "points": [ { "x", "y" }, … ] }`. The variable's `equation` is the lookup's input
  - arrays: `dimensions` (names from `specs.arrayDimensions`) and, where elements differ, `arrayEquations: [ { "forElements": [ … ], "equation" } ]`
  - `crossLevelGhostOf`: see modules below
- **`relationships`**: each has `from`, `to` and `polarity` (`"+"`, `"-"`, or `""` when unknown), and optionally `reasoning`. A causal loop diagram needs only `variables` (names) and `relationships`.
- **`modules`**: each has `name` and `parentModule` (`""` at the top level).
- **`specs`**: `startTime`, `stopTime`, `dt`, `timeUnits`, and optionally `integrationMethod` (`Euler` or `RK4`) and `arrayDimensions` (`[ { "name", "type": "labels"|"numeric", "elements"?, "size"? } ]`).

Graders simulate stock-and-flow models themselves, so equations must be complete and the names must match across `equation`, `inflows`/`outflows` and `relationships`.

### Naming
- **Matching.** Graders compare names ignoring case, and treat spaces, underscores and line breaks as the same: `Birth Rate`, `birth_rate` and `birth rate` are one variable. Some graders forgive more (hyphens, plurals), but do not rely on it: keep the names a test gives you exactly as written.
- **Uniqueness.** Two variables may not share a name under those rules.
- **Modules.** A variable inside a module is named `<module>.<name>`, with only its **immediate** module: `herd.calving`, even when `herd` sits inside another module. Module names are unique. Within its own module an equation may use the short name (`cattle`) or the qualified one (`herd.cattle`); `inflows` and `outflows` use qualified names.
- **Ghosts.** A module uses a variable from elsewhere through a ghost: a variable in the using module, named there (`herd.grass`), with `crossLevelGhostOf` set to the source's qualified name (`grass` at the top level, or `pasture.grass`). A ghost has no equation of its own; the using module's equations refer to it by its own name.

### Example
A stock with an inflow and an outflow, a lookup, and a module that uses the stock through a ghost:

```json
{
  "variables": [
    { "name": "grass", "type": "stock", "equation": "1000", "inflows": ["growth"], "outflows": ["grazing"], "units": "tons" },
    { "name": "growth", "type": "flow", "equation": "grass * growth rate", "uniflow": true, "units": "tons/month" },
    { "name": "grazing", "type": "flow", "equation": "grass * 0.05", "uniflow": true, "units": "tons/month" },
    { "name": "growth rate", "type": "variable", "equation": "grass", "units": "1/month",
      "graphicalFunction": { "points": [ { "x": 0, "y": 0.2 }, { "x": 1000, "y": 0.1 }, { "x": 2000, "y": 0 } ] } },
    { "name": "herd.cattle", "type": "stock", "equation": "50", "inflows": ["herd.calving"], "units": "head" },
    { "name": "herd.calving", "type": "flow", "equation": "cattle * grass / 100000", "uniflow": true, "units": "head/month" },
    { "name": "herd.grass", "type": "variable", "equation": "", "crossLevelGhostOf": "grass", "units": "tons" }
  ],
  "relationships": [
    { "from": "growth", "to": "grass", "polarity": "+" },
    { "from": "grazing", "to": "grass", "polarity": "-" },
    { "from": "grass", "to": "growth", "polarity": "+" },
    { "from": "growth rate", "to": "growth", "polarity": "+" },
    { "from": "grass", "to": "growth rate", "polarity": "-" },
    { "from": "grass", "to": "grazing", "polarity": "+" },
    { "from": "herd.calving", "to": "herd.cattle", "polarity": "+" },
    { "from": "herd.cattle", "to": "herd.calving", "polarity": "+" },
    { "from": "herd.grass", "to": "herd.calving", "polarity": "+" }
  ],
  "modules": [ { "name": "herd", "parentModule": "" } ],
  "specs": { "startTime": 0, "stopTime": 24, "dt": 0.25, "timeUnits": "months", "integrationMethod": "Euler" }
}
```

## Parameters
| Key | Meaning |
|---|---|
| `problemStatement` | The problem the user is studying. Put it before the first message |
| `backgroundKnowledge` | Facts the answer must use, with variable names to keep exactly as written. Put it before the first message |
| `attachments` | `[{ "path", "name"?, "id" }]`: files to treat as if the user had uploaded them. `path` is an **absolute path on the machine the harness runs on**, so the application must run on the same machine (or see the same filesystem at the same paths). `id` (`eval-file-1`, …) is the harness's name for the upload |
| `calibrationData` | `{ "series": { "<name>": [{ "time", "value" }] } }`: history the assistant may load and fit to. The [analysis service](#analysis-tools) serves it as `load_calibration_data` |
| `analysisTools` | `true` when the test expects scenario, sensitivity, calibration or optimization runs (see [Analysis tools](#analysis-tools)) |
| `unitChecking` | `true` when the test expects the assistant to be told about unit inconsistencies |
| `feedbackContent` | Loop-dominance results to discuss, for tests about explaining behaviour |
| `mode` | Same as `setup.mode` |

Experiment configs can add their own keys, e.g. which assistant or model to select. Those come through `parameters` too.

## Analysis tools
Tests with `analysisTools` give the assistant the harness's own analysis tools, so every application runs the same analyses on the same simulator against the same data. The first message's `setup` then carries:

```json
"analysis": { "url": "http://127.0.0.1:53412/", "session": "3f0c…", "tools": [ { "name", "description", "inputSchema" }, … ] }
```

Offer each of `tools` to your assistant as a tool of its own, with that name, description and input schema. When the assistant calls one, forward the call:

```
POST <analysis.url>
{ "session": "<analysis.session>", "tool": "run_scenario", "arguments": { … }, "model": { …sd-json… } }
```

- `model` is the application's **current** model, as sd-json: the tool runs on it (it is not changed).
- **200** `{ "result": { … } }`: give `result` to the assistant as the tool's result. A tool that could not do what was asked (an unknown variable, no data) still answers 200, with `{ "error": "…" }` as the result: pass it on too, so the assistant can correct itself.
- **404** `{ "error" }`: the session is not running (the test is over, or the session is wrong).
- **400** `{ "error" }`: no such tool, or the body is not JSON. **413**: the body is over 10 MB.

| Tool | Arguments | Result |
|---|---|---|
| `run_scenario` | `{ "overrides": { "<variable>": <number or equation> }, "outputs": [ … ] }` | the outputs over time, with the overrides applied |
| `run_sensitivity` | `{ "parameters": [ { "name", "values": [ … ] } ], "outputs": [ … ] }` | each output for the base run and every varied run |
| `load_calibration_data` | `{}` | the test's `calibrationData` (`{ "series": … }`), or an error when it has none |
| `run_calibration` | `{ "parameters": [ { "name", "min", "max" } ], "variable", "series" }` | the best values found and how well they fit |
| `run_optimization` | `{ "lever": { "name", "min", "max" }, "variable", "measure", "goal" }` | the best lever value found |

The `tools` list in `setup.analysis` is authoritative for the exact schemas. The harness records every call it serves and adds it to the test's tool calls, so you need not report these in `toolCalls`; a call you do report is not counted twice.

## Tool calls
Most tests grade the model and the text. A few also check what the assistant actually did. They read `toolCalls` by **name**, ignoring any `mcp__…__` or `client_` prefix, and by **arguments**:

| Check | Tool names and arguments looked for |
|---|---|
| Ran the model after its last change | a model change (`update_model`, `edit_variables`, `edit_relationships`, `edit_specs`, `edit_modules`, `generate_quantitative_model`, `generate_qualitative_model`), followed later by `run_model` |
| Read an uploaded document | `search_documents`, or a read (`read_file`, `read`) whose arguments contain the upload's `id`, its absolute `path` or its file name |
| What-if runs | `run_scenario` with `{ "overrides": { "<variable>": <value> }, "outputs": [ … ] }` |
| Sensitivity | `run_sensitivity` with `{ "parameters": [ { "name", "values": [ … ] } ], "outputs": [ … ] }` |
| Loaded the history | `load_calibration_data` |
| Calibration | `run_calibration` with `{ "parameters": [ { "name", "min", "max" } ], "variable", "series" }` |
| Optimization | `run_optimization` with `{ "lever": { "name", "min", "max" }, "variable", "measure", "goal" }` |

The last five are the [analysis tools](#analysis-tools): calls forwarded to the analysis service are recorded for you. An application whose tools do the same thing under other names can report them under these names. Report a tool under one of these names only if it really does what the name says. If `toolCalls` is omitted, the checks that need it fail (apart from the analysis tools the service recorded) and everything else is graded as usual.

## Cost
Report what each turn spent in the response's **`cost`**. That is the primary way, and the only one that works across machines.

Some applications never see a price: an AI service on the same machine makes the LLM calls and already reports each call's usage somewhere. For that case only, the harness offers a local listener as a convenience:

- set `"costReportPort": <port>` on the config. The harness listens on `http://127.0.0.1:<port>/` for the run (configs naming the same port share it).
- point the service's per-call reporting there. Each report is one `POST` of a JSON object (at most 10 MB) holding at least `{"provider": "…", "model": "…", "cost": <USD, or null when unpriced>}`; other fields are ignored. The listener answers `200 {"success": true}`, `400` for a body that is not JSON, `413` for one that is too large. sd-ai reports this way when started with `TOKEN_REPORTER_URL` set to that address; in a `launch` command, `{costUrl}` stands for it.
- the experiment must be `"sequential": true`. Reports are matched to turns by when they arrive (during the turn, plus a short settle).

What the listener hears is added to whatever `cost` your responses carry, so report in `cost` only what the service does not.

## Checking an implementation
```
node evals/protocol/conformance.js http://127.0.0.1:7777 ['{"assistant":"…"}']
```
This holds three short sessions (a causal loop diagram over two messages; a stock-and-flow model that must come back intact, convert and simulate; a discussion that must leave the model unchanged), sends a message without `setup` to check the error shape, and checks `/end`. Your assistant answers four tiny prompts and nothing is graded. A missing `cost` or `about` is reported as a warning. The simulation check needs python with PySD and is skipped, with a warning, without it. The optional JSON object is merged into `setup.parameters`.

## Running BEAMS against your application
Add an engine config to an experiment file in `evals/experiments/`:

```json
"your-app-opus": {
    "engine": "your-app",
    "url": "http://127.0.0.1:7777",
    "turnTimeoutMs": 3600000,
    "maxConcurrentSessions": 1,
    "additionalParameters": { "mode": "sfd" },
    "limits": { "requestsPerMinute": 2 }
}
```

- **`url`:** start your application before the run and leave it running. To have the harness start and stop it, give `"launch": "<command>"` instead. `{port}` in the command is replaced by a free port, and the app is then reached at `http://127.0.0.1:{port}`. The command runs from the folder that holds `evals/`. If a launched app exits during the run, the harness starts it again (at most 5 times).
- **`turnTimeoutMs`:** how long one turn may take (default 3600000, one hour).
- **`maxConcurrentSessions`:** how many sessions the app can hold at once (default: no limit).
- **Run:** `npm run evals -- -e evals/experiments/<file>.json`
