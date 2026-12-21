/**
 * Summary statistics of individual-based runs, and the comparison of a candidate's distribution of
 * a statistic with the reference model's.
 *
 * @module utilities/individualModels/stats
 */

/**
 * The statistics a check can read off one output series, given the check and the series' report
 * interval: `final`, `peak`, `peakIndex` (the index of the first maximum), `peakTime` (its time),
 * `mean` (over the whole series), and `at` (the value at the check's `time`).
 */
export const STATISTICS = {
    final: (series) => series[series.length - 1],
    peak: (series) => Math.max(...series),
    peakIndex: (series) => series.indexOf(Math.max(...series)),
    peakTime: (series, check, reportInterval) => series.indexOf(Math.max(...series)) * reportInterval,
    mean: (series) => series.reduce((a, b) => a + b, 0) / series.length,
    at: (series, check, reportInterval) => series[Math.round(check.time / reportInterval)],
};

/** A check's label in summaries and keys: `output:statistic`, with the time for `at`. */
export const labelOf = (check) => `${check.output}:${check.statistic}${check.statistic === 'at' ? check.time : ''}`;

/**
 * Mean, standard deviation and count of a list of numbers.
 * @param {Array<number>} xs
 * @returns {{mean: number, sd: number, n: number}}
 */
export const describe = function(xs) {
    const n = xs.length;
    const mean = xs.reduce((a, b) => a + b, 0) / n;
    const sd = n > 1 ? Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : 0;
    return { mean, sd, n };
};

/** How many standard errors of the difference a candidate's mean may sit from the reference's. */
export const BAND_STANDARD_ERRORS = 3;
/** The narrowest band, as a share of the reference mean, unless a check sets its own (`rel`). */
export const BAND_RELATIVE_FLOOR = 0.05;

/**
 * Whether a candidate's distribution of a statistic agrees with the reference's: their means differ
 * by no more than the widest of BAND_STANDARD_ERRORS standard errors of the difference,
 * a relative floor (the check's `rel`, else BAND_RELATIVE_FLOOR) of the reference mean, and the check's
 * absolute floor (`abs`).
 * @param {{mean: number, sd: number, n: number}} reference
 * @param {{mean: number, sd: number, n: number}} candidate
 * @param {{abs: number, rel?: number}} check The check's floors; `abs` is in the output's units
 * @returns {{agrees: boolean, band: number, difference: number}}
 */
export const agrees = function(reference, candidate, check) {
    const se = Math.sqrt(reference.sd ** 2 / reference.n + candidate.sd ** 2 / candidate.n);
    const rel = check.rel ?? BAND_RELATIVE_FLOOR;
    const band = Math.max(BAND_STANDARD_ERRORS * se, rel * Math.abs(reference.mean), check.abs);
    const difference = Math.abs(candidate.mean - reference.mean);
    return { agrees: difference <= band, band, difference };
};

/**
 * The distribution of every checked statistic at every setting, from a list of answered runs.
 * @param {Array<string>} settings The settings to summarize
 * @param {Array<Object>} checks The checks, with outputs named as the runs name them
 * @param {number} reportInterval The runs' report interval
 * @param {Array<{setting: string, outputs: Object}>} runs Runs, each tagged with its setting
 * @returns {Object<string, Object<string, {mean: number, sd: number, n: number}>>} setting -> label -> distribution
 */
export const summarize = function(settings, checks, reportInterval, runs) {
    const out = {};
    for (const setting of settings) {
        const mine = runs.filter((r) => r.setting === setting && r.outputs);
        out[setting] = {};
        for (const check of checks) {
            const values = mine.map((r) => r.outputs[check.output]).filter(Array.isArray).map((series) => STATISTICS[check.statistic](series, check, reportInterval));
            if (values.length > 0) out[setting][labelOf(check)] = describe(values);
        }
    }
    return out;
};

/**
 * Whether a candidate's distribution of a statistic agrees with a single value (a deterministic
 * model's, e.g. a stock-and-flow model's): its mean is within the widest of
 * BAND_STANDARD_ERRORS of its own standard errors, the check's `rel` of the value, and its `abs`.
 * @param {number} value
 * @param {{mean: number, sd: number, n: number}} candidate
 * @param {{abs: number, rel: number}} check
 * @returns {{agrees: boolean, band: number, difference: number}}
 */
export const agreesWithValue = function(value, candidate, check) {
    const band = Math.max(BAND_STANDARD_ERRORS * candidate.sd / Math.sqrt(candidate.n), check.rel * Math.abs(value), check.abs);
    const difference = Math.abs(candidate.mean - value);
    return { agrees: difference <= band, band, difference };
};
