/**
 * The harness's own environment, settled before anything else in evals/run.js is loaded.
 *
 * TOKEN_REPORTER_URL tells sd-ai code to POST every LLM call it makes to that address. The harness
 * makes LLM calls of its own (judges, the scripted user's router) through that same code, and its
 * cost listener (evals/protocol/costListener.js) may be the address a shell or .env points there.
 * Those calls would then be charged to the app's turn as well as to the harness: counted twice. So
 * the harness never reports its own calls. config.js reads the variable once, when it is first
 * imported, which is why this module must be run.js's first import; run.js removes it again after
 * loading .env, so an app the harness launches does not inherit it either (a launch command that
 * wants it names it, with `{costUrl}`).
 *
 * @module evals/harnessEnv
 */

delete process.env.TOKEN_REPORTER_URL;
