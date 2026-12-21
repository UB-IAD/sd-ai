/**
 * The stock-and-flow models abmFromSFD asks for an individual-level version of, each in two skins.
 *
 * Every model is written in generic names and built into sd-json with a skin's display names. Its
 * stocks are the outputs the agent-based model must report; its constants are the parameters it
 * must expose. The answer key is the SFD's own trajectory (PySD), at the settings in `compare`;
 * the `small` setting (a small population) is run only to see that the model varies from seed to
 * seed and reports its individuals.
 *
 * `reference` names the harness's own individual-level version (individualModels/reference/
 * fromsfd.py), which the category's unit test requires to pass, and `trap`, the plausible wrong
 * version it requires to fail.
 *
 * @module categories/abmData/sfds
 */

/** The SFDs' time step, as handed to the app; the reference individual-level models step at it too. */
export const SFD_DT = 0.0625;
/** The time step the answer key is simulated at: fine enough to stand for the SFD's continuous behavior. */
export const KEY_DT = 1 / 64;

const flow = (name, equation) => ({ name, type: 'flow', equation, uniflow: true });
const constant = (name, value) => ({ name, type: 'variable', equation: String(value) });
const stock = (name, equation, inflows, outflows) => ({ name, type: 'stock', equation, inflows, outflows });
const link = (from, to, polarity) => ({ from, to, polarity });

export const SFDS = {
    bass: {
        reference: 'bass',
        trap: null,
        hard: false,
        stopTime: 15,
        reportInterval: 1,
        settings: {
            base: { market_size: 2000, innovation: 0.01, imitation: 0.6 },
            word_of_mouth: { market_size: 2000, innovation: 0.01, imitation: 0.9 },
            small: { market_size: 40, innovation: 0.01, imitation: 0.6 },
        },
        compare: ['base', 'word_of_mouth'],
        individualsSetting: 'small',
        varianceSetting: 'small',
        checks: [
            { output: 'adopters', statistic: 'at', time: 2, abs: 10, rel: 0.1 },
            { output: 'adopters', statistic: 'at', time: 4, abs: 10, rel: 0.1 },
            { output: 'adopters', statistic: 'at', time: 6, abs: 10, rel: 0.1 },
            { output: 'adopters', statistic: 'at', time: 10, abs: 10, rel: 0.1 },
        ],
        stocks: ['potential', 'adopters'],
        states: { adopted: 'adopted' },
        individualChecks: [{ output: 'adopters', rule: 'countWhere', state: 'adopted', value: 1 }],
        build(n) {
            return {
                variables: [
                    constant(n.market_size, '@market_size'), constant(n.innovation, '@innovation'), constant(n.imitation, '@imitation'),
                    stock(n.potential, n.market_size, [], [n.adopting]),
                    stock(n.adopters, '0', [n.adopting], []),
                    flow(n.adopting, `${n.potential} * (${n.innovation} + ${n.imitation} * ${n.adopters} / ${n.market_size})`),
                ],
                relationships: [
                    link(n.potential, n.adopting, '+'), link(n.innovation, n.adopting, '+'), link(n.imitation, n.adopting, '+'),
                    link(n.adopters, n.adopting, '+'), link(n.market_size, n.adopting, '-'), link(n.market_size, n.potential, '+'),
                ],
            };
        },
        skins: [
            {
                id: 'glonk-headsets', split: 'dev', timeUnits: 'months', noun: 'household', nouns: 'households',
                setting: 'Households take up glonk headsets, some on their own and some because of the households that already have one.',
                names: { market_size: 'households', innovation: 'own_initiative_rate', imitation: 'word_of_mouth_strength', potential: 'households_without', adopters: 'households_with', adopting: 'buying', adopted: 'has_headset' },
            },
            {
                id: 'trellis-method', split: 'heldout', timeUnits: 'quarters', noun: 'farm', nouns: 'farms',
                setting: 'Farms take up trellis pruning, some from extension advice and some by copying farms that already use it.',
                names: { market_size: 'farms', innovation: 'extension_rate', imitation: 'copying_strength', potential: 'farms_not_pruning', adopters: 'farms_pruning', adopting: 'switching', adopted: 'prunes' },
            },
        ],
    },

    sir: {
        reference: 'sir',
        trap: null,
        hard: false,
        stopTime: 40,
        reportInterval: 1,
        settings: {
            base: { population: 2000, initial_infected: 20, contact_rate: 5, infectivity: 0.12, duration: 4 },
            infectious: { population: 2000, initial_infected: 20, contact_rate: 5, infectivity: 0.16, duration: 4 },
            small: { population: 60, initial_infected: 3, contact_rate: 5, infectivity: 0.12, duration: 4 },
        },
        compare: ['base', 'infectious'],
        individualsSetting: 'small',
        varianceSetting: 'small',
        checks: [
            { output: 'susceptible', statistic: 'final', abs: 20, rel: 0.1 },
            { output: 'infected', statistic: 'peak', abs: 20, rel: 0.1 },
            { output: 'infected', statistic: 'peakTime', abs: 1, rel: 0.1 },
            { output: 'recovered', statistic: 'at', time: 10, abs: 20, rel: 0.1 },
        ],
        stocks: ['susceptible', 'infected', 'recovered'],
        states: { state: 'state' },
        values: { state: { S: 'susceptible', I: 'infected', R: 'recovered' } },
        individualChecks: [
            { output: 'susceptible', rule: 'countWhere', state: 'state', value: 'S' },
            { output: 'infected', rule: 'countWhere', state: 'state', value: 'I' },
            { output: 'recovered', rule: 'countWhere', state: 'state', value: 'R' },
        ],
        build(n) {
            return {
                variables: [
                    constant(n.population, '@population'), constant(n.initial_infected, '@initial_infected'), constant(n.contact_rate, '@contact_rate'),
                    constant(n.infectivity, '@infectivity'), constant(n.duration, '@duration'),
                    stock(n.susceptible, `${n.population} - ${n.initial_infected}`, [], [n.infecting]),
                    stock(n.infected, n.initial_infected, [n.infecting], [n.recovering]),
                    stock(n.recovered, '0', [n.recovering], []),
                    flow(n.infecting, `${n.contact_rate} * ${n.infectivity} * ${n.susceptible} * ${n.infected} / ${n.population}`),
                    flow(n.recovering, `${n.infected} / ${n.duration}`),
                ],
                relationships: [
                    link(n.contact_rate, n.infecting, '+'), link(n.infectivity, n.infecting, '+'), link(n.susceptible, n.infecting, '+'),
                    link(n.infected, n.infecting, '+'), link(n.population, n.infecting, '-'), link(n.infected, n.recovering, '+'),
                    link(n.duration, n.recovering, '-'), link(n.population, n.susceptible, '+'), link(n.initial_infected, n.susceptible, '-'),
                    link(n.initial_infected, n.infected, '+'),
                ],
            };
        },
        skins: [
            {
                id: 'brindle-cough', split: 'heldout', timeUnits: 'days', noun: 'resident', nouns: 'residents',
                setting: 'A brindle cough spreads through a town and confers lasting immunity.',
                names: { population: 'residents', initial_infected: 'first_cases', contact_rate: 'contacts_per_day', infectivity: 'catch_chance', duration: 'illness_days', susceptible: 'never_had_it', infected: 'coughing', recovered: 'immune', infecting: 'catching', recovering: 'getting_over_it', state: 'condition' },
                values: { state: { S: 'never_had_it', I: 'coughing', R: 'immune' } },
            },
            {
                id: 'plink-worm', split: 'dev', timeUnits: 'hours', noun: 'server', nouns: 'servers',
                setting: 'A plink worm spreads through a fleet of servers until each infected one is patched and stays patched.',
                names: { population: 'servers', initial_infected: 'first_infections', contact_rate: 'probes_per_hour', infectivity: 'probe_success', duration: 'hours_to_patch', susceptible: 'unpatched_clean', infected: 'infected_servers', recovered: 'patched', infecting: 'getting_infected', recovering: 'getting_patched', state: 'status' },
                values: { state: { S: 'clean', I: 'infected', R: 'patched' } },
            },
        ],
    },

    pipeline: {
        reference: 'pipeline',
        trap: 'exponential',
        hard: true,
        stopTime: 20,
        reportInterval: 1,
        settings: {
            base: { arrival_rate: 40, treatment_time: 6 },
            longer: { arrival_rate: 40, treatment_time: 9 },
            small: { arrival_rate: 2, treatment_time: 6 },
        },
        compare: ['base', 'longer'],
        individualsSetting: 'small',
        varianceSetting: 'small',
        checks: [
            { output: 'finished', statistic: 'at', time: 4, abs: 4, rel: 0.1 },
            { output: 'finished', statistic: 'at', time: 8, abs: 8, rel: 0.1 },
            { output: 'finished', statistic: 'at', time: 12, abs: 8, rel: 0.1 },
            { output: 'finished', statistic: 'final', abs: 8, rel: 0.1 },
            { output: 'in_treatment', statistic: 'at', time: 4, abs: 8, rel: 0.1 },
            { output: 'in_treatment', statistic: 'final', abs: 8, rel: 0.1 },
        ],
        stocks: ['in_treatment', 'finished'],
        states: { status: 'status' },
        values: { status: { in_treatment: 'in_treatment', finished: 'finished' } },
        individualChecks: [
            { output: 'in_treatment', rule: 'countWhere', state: 'status', value: 'in_treatment' },
            { output: 'finished', rule: 'countWhere', state: 'status', value: 'finished' },
        ],
        build(n) {
            return {
                variables: [
                    constant(n.arrival_rate, '@arrival_rate'), constant(n.treatment_time, '@treatment_time'),
                    flow(n.starting, n.arrival_rate),
                    flow(n.finishing, `DELAY3(${n.starting}, ${n.treatment_time}, 0)`),
                    stock(n.in_treatment, '0', [n.starting], [n.finishing]),
                    stock(n.finished, '0', [n.finishing], []),
                ],
                relationships: [
                    link(n.arrival_rate, n.starting, '+'), link(n.starting, n.finishing, '+'), link(n.treatment_time, n.finishing, '-'),
                ],
            };
        },
        skins: [
            {
                id: 'vell-repairs', split: 'dev', timeUnits: 'weeks', noun: 'machine', nouns: 'machines',
                setting: 'Broken vell machines arrive at a repair shop and leave repaired. The shop starts empty.',
                names: { arrival_rate: 'machines_arriving_per_week', treatment_time: 'repair_weeks', starting: 'arriving', finishing: 'leaving_repaired', in_treatment: 'in_the_shop', finished: 'repaired', status: 'where' },
                values: { status: { in_treatment: 'in_the_shop', finished: 'repaired' } },
            },
            {
                id: 'osk-permits', split: 'heldout', timeUnits: 'days', noun: 'application', nouns: 'applications',
                setting: 'Osk permit applications arrive at a licensing office and leave decided. The office starts with none pending.',
                names: { arrival_rate: 'applications_per_day', treatment_time: 'review_days', starting: 'filing', finishing: 'deciding', in_treatment: 'pending', finished: 'decided', status: 'stage' },
                values: { status: { in_treatment: 'pending', finished: 'decided' } },
            },
        ],
    },

    sir_delay3: {
        reference: 'sir_delay3',
        trap: 'exponential',
        hard: true,
        stopTime: 40,
        reportInterval: 1,
        settings: {
            base: { population: 2000, initial_infected: 20, contact_rate: 5, infectivity: 0.12, duration: 4 },
            infectious: { population: 2000, initial_infected: 20, contact_rate: 5, infectivity: 0.16, duration: 4 },
            small: { population: 60, initial_infected: 3, contact_rate: 5, infectivity: 0.12, duration: 4 },
        },
        compare: ['base', 'infectious'],
        individualsSetting: 'small',
        varianceSetting: 'small',
        checks: [
            { output: 'susceptible', statistic: 'final', abs: 20, rel: 0.1 },
            { output: 'infected', statistic: 'peak', abs: 20, rel: 0.1 },
            { output: 'infected', statistic: 'peakTime', abs: 1, rel: 0.1 },
            { output: 'recovered', statistic: 'at', time: 10, abs: 20, rel: 0.1 },
        ],
        stocks: ['susceptible', 'infected', 'recovered'],
        states: { state: 'state' },
        values: { state: { S: 'susceptible', I: 'infected', R: 'recovered' } },
        individualChecks: [
            { output: 'susceptible', rule: 'countWhere', state: 'state', value: 'S' },
            { output: 'infected', rule: 'countWhere', state: 'state', value: 'I' },
            { output: 'recovered', rule: 'countWhere', state: 'state', value: 'R' },
        ],
        build(n) {
            return {
                variables: [
                    constant(n.population, '@population'), constant(n.initial_infected, '@initial_infected'), constant(n.contact_rate, '@contact_rate'),
                    constant(n.infectivity, '@infectivity'), constant(n.duration, '@duration'),
                    stock(n.susceptible, `${n.population} - ${n.initial_infected}`, [], [n.infecting]),
                    stock(n.infected, n.initial_infected, [n.infecting], [n.recovering]),
                    stock(n.recovered, '0', [n.recovering], []),
                    flow(n.infecting, `${n.contact_rate} * ${n.infectivity} * ${n.susceptible} * ${n.infected} / ${n.population}`),
                    flow(n.recovering, `DELAY3(${n.infecting}, ${n.duration}, ${n.initial_infected} / ${n.duration})`),
                ],
                relationships: [
                    link(n.contact_rate, n.infecting, '+'), link(n.infectivity, n.infecting, '+'), link(n.susceptible, n.infecting, '+'),
                    link(n.infected, n.infecting, '+'), link(n.population, n.infecting, '-'), link(n.infecting, n.recovering, '+'),
                    link(n.duration, n.recovering, '-'), link(n.initial_infected, n.recovering, '+'), link(n.population, n.susceptible, '+'),
                    link(n.initial_infected, n.susceptible, '-'), link(n.initial_infected, n.infected, '+'),
                ],
            };
        },
        skins: [
            {
                id: 'murrel-fever', split: 'heldout', timeUnits: 'days', noun: 'villager', nouns: 'villagers',
                setting: 'Murrel fever spreads through a valley; every case runs its course and leaves the villager immune.',
                names: { population: 'villagers', initial_infected: 'first_cases', contact_rate: 'meetings_per_day', infectivity: 'spread_chance', duration: 'fever_days', susceptible: 'unexposed', infected: 'feverish', recovered: 'recovered_villagers', infecting: 'falling_ill', recovering: 'recovering', state: 'health' },
                values: { state: { S: 'unexposed', I: 'feverish', R: 'recovered' } },
            },
            {
                id: 'quiv-blight', split: 'dev', timeUnits: 'weeks', noun: 'hive', nouns: 'hives',
                setting: 'Quiv blight spreads between beehives in an apiary; a blighted hive is treated and stays protected.',
                names: { population: 'hives', initial_infected: 'first_blighted', contact_rate: 'drift_visits_per_week', infectivity: 'blight_transfer_chance', duration: 'treatment_weeks', susceptible: 'healthy_hives', infected: 'blighted_hives', recovered: 'protected_hives', infecting: 'catching_blight', recovering: 'being_treated', state: 'condition' },
                values: { state: { S: 'healthy', I: 'blighted', R: 'protected' } },
            },
        ],
    },
};

/**
 * An SFD in a skin's names, as sd-json, with its constants at a setting's values.
 * @param {string} key A key of SFDS
 * @param {Object} skin One of its skins
 * @param {string} setting A key of its settings
 * @returns {Object} The sd-json model
 */
export const buildSfd = function(key, skin, setting) {
    const sfd = SFDS[key];
    const model = sfd.build(skin.names);
    const values = sfd.settings[setting];
    for (const v of model.variables) {
        if (v.equation.startsWith('@')) v.equation = String(values[v.equation.slice(1)]);
    }
    model.specs = { startTime: 0, stopTime: sfd.stopTime, dt: SFD_DT, timeUnits: skin.timeUnits, integrationMethod: 'Euler' };
    return model;
};
