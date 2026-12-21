/**
 * The individual-based mechanics the categories are built from: one per reference model in
 * reference/, each with its generic parameters, outputs and per-individual states, the statistics a
 * candidate must reproduce, the per-individual checks, the formulation errors it can carry
 * (`traps`), the specification a prompt states, and the skins that dress it in names of its own.
 *
 * A specification states every rule. The rules a trap is about can be stated two ways:
 * `explicit` names the formulation outright; `indirect` states only what it means, in the domain's
 * words, so the modeler must work out the formulation.
 *
 * @module utilities/individualModels/mechanics
 */

const tick = (x) => `\`${x}\``;

/**
 * A skin: the names and nouns one scenario uses. `parameters`, `outputs`, `states` map generic names
 * to display names; `values` maps a state's generic values to display values.
 */

export const MECHANICS = {
    contagion: {
        traps: ['linear_recovery', 'sequential'],
        stopTime: 40,
        reportInterval: 1,
        settings: {
            base: { population: 300, initial_infectious: 5, contacts: 4, transmission: 0.15, duration: 2 },
            faster: { population: 300, initial_infectious: 5, contacts: 4, transmission: 0.25, duration: 2 },
            fewer: { population: 300, initial_infectious: 5, contacts: 3, transmission: 0.15, duration: 2 },
        },
        individualsSetting: 'base',
        varianceSetting: 'base',
        checks: [
            { output: 'susceptible', statistic: 'final', abs: 3 },
            { output: 'infectious', statistic: 'peak', abs: 2 },
            { output: 'infectious', statistic: 'peakIndex', abs: 1 },
            { output: 'recovered', statistic: 'final', abs: 3 },
        ],
        individualChecks: [
            { output: 'susceptible', rule: 'countWhere', state: 'state', value: 'S' },
            { output: 'infectious', rule: 'countWhere', state: 'state', value: 'I' },
            { output: 'recovered', rule: 'countWhere', state: 'state', value: 'R' },
        ],
        spec(skin, { stopTime, reportInterval }, phrasing) {
            const p = skin.parameters, o = skin.outputs, v = skin.values.state, st = skin.states.state;
            const [S, I, R] = [tick(v.S), tick(v.I), tick(v.R)];
            const timing = phrasing.sequential === 'indirect'
                ? `What passes between ${skin.nouns} in a ${skin.period} only shows up in what they do from the next ${skin.period} on.`
                : `Everyone acts on the ${tick(st)} values as they stood at the start of the ${skin.period}: a ${skin.noun} that becomes ${I} during a ${skin.period} only starts passing it on in the next one.`;
            const recovery = phrasing.linear_recovery === 'indirect'
                ? `every ${skin.noun} that was ${I} at the start of the ${skin.period} becomes ${R} at a continuous-time rate of 1/${tick(p.duration)} per ${skin.period}, applied once per ${skin.period}.`
                : `every ${skin.noun} that was ${I} at the start of the ${skin.period} becomes ${R} with probability 1 - exp(-1/${tick(p.duration)}): the per-${skin.period} probability of a continuous-time rate of 1/${tick(p.duration)} per ${skin.period}.`;
            return [
                `${skin.setting} There are ${tick(p.population)} ${skin.nouns}, mixing at random, followed one ${skin.period} at a time for ${stopTime} ${skin.period}s.`,
                `Each ${skin.noun} has a ${tick(st)} that is ${S}, ${I} or ${R}. At time 0, ${tick(p.initial_infectious)} ${skin.nouns} chosen at random are ${I}; the rest are ${S}.`,
                `Each ${skin.period}:`,
                `1. Every ${skin.noun} that is ${I} at the start of the ${skin.period} meets ${tick(p.contacts)} different other ${skin.nouns}, chosen at random from all the others. Each ${S} ${skin.noun} it meets becomes ${I} with probability ${tick(p.transmission)}. ${timing}`,
                `2. Then ${recovery}`,
                `Outputs: ${tick(o.susceptible)}, ${tick(o.infectious)} and ${tick(o.recovered)} are how many ${skin.nouns} are ${S}, ${I} and ${R}.`,
            ].join('\n');
        },
        skins: [
            {
                id: 'zib-rumor', setting: 'A rumor moves through a settlement of zibs.', noun: 'zib', nouns: 'zibs', period: 'day',
                parameters: { population: 'zib_count', initial_infectious: 'initial_tellers', contacts: 'chats_per_day', transmission: 'persuasion_chance', duration: 'telling_days' },
                outputs: { susceptible: 'unaware_zibs', infectious: 'telling_zibs', recovered: 'bored_zibs' },
                states: { state: 'mood' }, values: { state: { S: 'unaware', I: 'telling', R: 'bored' } },
            },
            {
                id: 'quell-blight', setting: 'A blight spreads between quell trees whose roots touch at random.', noun: 'quell tree', nouns: 'quell trees', period: 'week',
                parameters: { population: 'tree_count', initial_infectious: 'initial_blighted', contacts: 'root_touches_per_week', transmission: 'spread_chance', duration: 'blight_weeks' },
                outputs: { susceptible: 'healthy_trees', infectious: 'blighted_trees', recovered: 'immune_trees' },
                states: { state: 'health' }, values: { state: { S: 'healthy', I: 'blighted', R: 'immune' } },
            },
            {
                id: 'vorn-fad', setting: 'A fad for painted shells passes among vorns.', noun: 'vorn', nouns: 'vorns', period: 'month',
                parameters: { population: 'vorn_count', initial_infectious: 'initial_fans', contacts: 'visits_per_month', transmission: 'conversion_chance', duration: 'fan_months' },
                outputs: { susceptible: 'untouched_vorns', infectious: 'fan_vorns', recovered: 'over_it_vorns' },
                states: { state: 'stance' }, values: { state: { S: 'untouched', I: 'fan', R: 'over_it' } },
            },
            {
                id: 'drell-glitch', setting: 'A firmware glitch spreads between drell robots that sync with each other at random.', noun: 'drell', nouns: 'drells', period: 'hour',
                parameters: { population: 'drell_count', initial_infectious: 'initial_glitched', contacts: 'syncs_per_hour', transmission: 'glitch_chance', duration: 'glitch_hours' },
                outputs: { susceptible: 'clean_drells', infectious: 'glitched_drells', recovered: 'patched_drells' },
                states: { state: 'status' }, values: { state: { S: 'clean', I: 'glitched', R: 'patched' } },
            },
        ],
    },

    relocation: {
        traps: ['four_neighbors', 'synchronous'],
        stopTime: 30,
        reportInterval: 1,
        settings: {
            base: { width: 20, height: 20, individuals: 320, share_first_kind: 0.5, tolerance: 0.5 },
            strict: { width: 20, height: 20, individuals: 320, share_first_kind: 0.5, tolerance: 0.6 },
            sparse: { width: 20, height: 20, individuals: 280, share_first_kind: 0.5, tolerance: 0.5 },
        },
        individualsSetting: 'base',
        varianceSetting: 'base',
        checks: [
            { output: 'similarity', statistic: 'final', abs: 0.005, rel: 0.02 },
            { output: 'discontent', statistic: 'mean', abs: 0.5 },
            { output: 'moves', statistic: 'mean', abs: 0.5 },
        ],
        individualChecks: [
            { output: 'discontent', rule: 'countWhere', state: 'content', value: 0 },
        ],
        spec(skin, { stopTime, reportInterval }, phrasing) {
            const p = skin.parameters, o = skin.outputs, k = skin.values.kind;
            const neighbors = phrasing.four_neighbors === 'indirect'
                ? `A ${skin.noun}'s neighbors are the ${skin.nouns} in the cells touching its cell, even only at a corner.`
                : `A ${skin.noun}'s neighbors are the ${skin.nouns} in the eight cells around its cell (the Moore neighborhood: diagonals included).`;
            const order = phrasing.synchronous === 'indirect'
                ? `Each ${skin.period}, the ${skin.nouns} take turns, in a new random order each ${skin.period}.`
                : `Each ${skin.period}, the ${skin.nouns} act one at a time, in a fresh random order each ${skin.period}, and each sees the grid as the moves before it in that ${skin.period} have left it (asynchronous updating).`;
            return [
                `${skin.setting} The ground is a grid of ${tick(p.width)} by ${tick(p.height)} cells that wraps around at its edges (a torus). At time 0, ${tick(p.individuals)} ${skin.nouns} are placed in distinct cells chosen at random; a share ${tick(p.share_first_kind)} of them (rounded to the nearest whole number) are of ${tick(skin.states.kind)} ${tick(k.A)} and the rest ${tick(k.B)}. The model runs for ${stopTime} ${skin.period}s.`,
                `${neighbors} A ${skin.noun} is content when at least a share ${tick(p.tolerance)} of its neighbors are of its own ${tick(skin.states.kind)}; a ${skin.noun} with no neighbors is content.`,
                `${order} When its turn comes, a ${skin.noun} that is not content moves to an empty cell chosen at random from all empty cells.`,
                `Outputs: ${tick(o.discontent)} is how many ${skin.nouns} are not content at the end of the ${skin.period}; ${tick(o.similarity)} is the average, over all ${skin.nouns}, of the share of its neighbors of its own ${tick(skin.states.kind)} (1 for one with no neighbors); ${tick(o.moves)} is how many moves were made during the ${skin.period} (0 at time 0).`,
                `Per ${skin.noun}: its ${tick(skin.states.kind)} and ${tick(skin.states.content)} (1 when content, 0 when not).`,
            ].join('\n');
        },
        skins: [
            {
                id: 'blib-roost', setting: 'Two kinds of blibs roost on a cliff face and shift roosts when the company does not suit them.', noun: 'blib', nouns: 'blibs', period: 'night',
                parameters: { width: 'cliff_width', height: 'cliff_height', individuals: 'blib_count', share_first_kind: 'share_striped', tolerance: 'comfort_share' },
                outputs: { discontent: 'restless_blibs', similarity: 'like_company', moves: 'roost_changes' },
                states: { kind: 'plumage', content: 'settled' }, values: { kind: { A: 'striped', B: 'speckled' } },
            },
            {
                id: 'mox-stall', setting: 'Two guilds of mox traders keep stalls in a market square and move their stall when surrounded by the other guild.', noun: 'mox', nouns: 'mox traders', period: 'market day',
                parameters: { width: 'square_width', height: 'square_depth', individuals: 'trader_count', share_first_kind: 'share_copper_guild', tolerance: 'guild_comfort' },
                outputs: { discontent: 'unhappy_traders', similarity: 'guild_clustering', moves: 'stall_moves' },
                states: { kind: 'guild', content: 'happy' }, values: { kind: { A: 'copper', B: 'tin' } },
            },
            {
                id: 'phen-reef', setting: 'Two colors of phen polyps hold places on a reef plate and drift off when surrounded by the other color.', noun: 'phen', nouns: 'phens', period: 'tide',
                parameters: { width: 'plate_width', height: 'plate_height', individuals: 'phen_count', share_first_kind: 'share_amber', tolerance: 'color_comfort' },
                outputs: { discontent: 'drifting_phens', similarity: 'color_clustering', moves: 'drifts' },
                states: { kind: 'color', content: 'anchored' }, values: { kind: { A: 'amber', B: 'violet' } },
            },
            {
                id: 'quob-desk', setting: 'Two teams of quob engineers pick desks on an open floor and move when the desks around them are mostly the other team.', noun: 'quob', nouns: 'quobs', period: 'sprint',
                parameters: { width: 'floor_columns', height: 'floor_rows', individuals: 'quob_count', share_first_kind: 'share_team_north', tolerance: 'team_comfort' },
                outputs: { discontent: 'unsettled_quobs', similarity: 'team_clustering', moves: 'desk_moves' },
                states: { kind: 'team', content: 'settled' }, values: { kind: { A: 'north', B: 'south' } },
            },
        ],
    },

    colony: {
        traps: ['linear_rates', 'newborns_act'],
        stopTime: 20,
        reportInterval: 1,
        settings: {
            base: { initial_population: 120, maturity: 2, mortality_young: 0.15, mortality_mature: 0.3, fertility: 0.9, max_initial_age: 8 },
            harsh: { initial_population: 120, maturity: 2, mortality_young: 0.15, mortality_mature: 0.45, fertility: 0.9, max_initial_age: 8 },
            late: { initial_population: 120, maturity: 3, mortality_young: 0.15, mortality_mature: 0.3, fertility: 0.9, max_initial_age: 8 },
        },
        individualsSetting: 'base',
        varianceSetting: 'base',
        checks: [
            { output: 'population', statistic: 'final', abs: 3 },
            { output: 'mature', statistic: 'final', abs: 3 },
            { output: 'births', statistic: 'mean', abs: 1 },
            { output: 'deaths', statistic: 'mean', abs: 1 },
        ],
        individualChecks: [
            { output: 'population', rule: 'count' },
            { output: 'mature', rule: 'countWhere', state: 'mature', value: 1 },
        ],
        spec(skin, { stopTime, reportInterval }, phrasing) {
            const p = skin.parameters, o = skin.outputs;
            const rates = phrasing.linear_rates === 'indirect'
                ? `${skin.Nouns} die at a continuous-time rate of ${tick(p.mortality_young)} per ${skin.period} while younger than ${tick(p.maturity)} ${skin.period}s and ${tick(p.mortality_mature)} per ${skin.period} from then on, and each mature one gives birth at a continuous-time rate of ${tick(p.fertility)} per ${skin.period}; the model applies these once per ${skin.period}, at most one birth per ${skin.noun} per ${skin.period}.`
                : `A ${skin.noun} younger than ${tick(p.maturity)} ${skin.period}s dies in a ${skin.period} with probability 1 - exp(-${tick(p.mortality_young)}), and an older one with probability 1 - exp(-${tick(p.mortality_mature)}): the per-${skin.period} probabilities of those continuous-time rates. A mature ${skin.noun} gives birth to one newborn in a ${skin.period} with probability 1 - exp(-${tick(p.fertility)}).`;
            const newborns = phrasing.newborns_act === 'indirect'
                ? `A ${skin.period}'s newborns are counted into the ${skin.group} only as the ${skin.period} closes, at age 0.`
                : `Newborns join the ${skin.group} at the end of the ${skin.period}, at age 0: they neither die nor give birth in the ${skin.period} they are born, and they do not age in it.`;
            return [
                `${skin.setting} At time 0 there are ${tick(p.initial_population)} ${skin.nouns}, each with a whole-number ${tick(skin.states.age)} in ${skin.period}s drawn at random from 0 to ${tick(p.max_initial_age)}. The model runs for ${stopTime} ${skin.period}s. A ${skin.noun} is mature when its ${tick(skin.states.age)} is at least ${tick(p.maturity)}.`,
                `${rates}`,
                `Each ${skin.period}, in this order: every ${skin.noun} alive at the start of the ${skin.period} may die; then every mature ${skin.noun} still alive may give birth; then the survivors age by one ${skin.period}. ${newborns}`,
                `Outputs: ${tick(o.population)} and ${tick(o.mature)} are how many ${skin.nouns}, and how many mature ones, there are at the end of the ${skin.period}; ${tick(o.births)} and ${tick(o.deaths)} are how many were born and died during it (0 at time 0).`,
                `Per ${skin.noun}: its ${tick(skin.states.age)} and ${tick(skin.states.mature)} (1 when mature, 0 when not).`,
            ].join('\n');
        },
        skins: [
            {
                id: 'tarn-beetle', setting: 'A colony of tarn beetles lives in a sealed terrarium.', noun: 'tarn beetle', nouns: 'tarn beetles', Nouns: 'Tarn beetles', period: 'season', group: 'colony',
                parameters: { initial_population: 'initial_beetles', maturity: 'breeding_age', mortality_young: 'larval_death_rate', mortality_mature: 'adult_death_rate', fertility: 'laying_rate', max_initial_age: 'oldest_initial_age' },
                outputs: { population: 'beetles', mature: 'adult_beetles', births: 'hatchings', deaths: 'beetle_deaths' },
                states: { age: 'age', mature: 'adult' },
            },
            {
                id: 'ploom-herd', setting: 'A herd of plooms grazes an island with no predators.', noun: 'ploom', nouns: 'plooms', Nouns: 'Plooms', period: 'year', group: 'herd',
                parameters: { initial_population: 'initial_plooms', maturity: 'calving_age', mortality_young: 'calf_death_rate', mortality_mature: 'adult_death_rate', fertility: 'calving_rate', max_initial_age: 'oldest_initial_age' },
                outputs: { population: 'plooms', mature: 'grown_plooms', births: 'calvings', deaths: 'ploom_deaths' },
                states: { age: 'years', mature: 'grown' },
            },
            {
                id: 'skev-cell', setting: 'A culture of skev cells grows in a dish.', noun: 'skev cell', nouns: 'skev cells', Nouns: 'Skev cells', period: 'cycle', group: 'culture',
                parameters: { initial_population: 'initial_cells', maturity: 'division_age', mortality_young: 'young_lysis_rate', mortality_mature: 'old_lysis_rate', fertility: 'budding_rate', max_initial_age: 'oldest_initial_age' },
                outputs: { population: 'cells', mature: 'budding_capable_cells', births: 'buds', deaths: 'lysed_cells' },
                states: { age: 'cycles_old', mature: 'can_bud' },
            },
            {
                id: 'gorm-guild', setting: 'A guild of gorm crafters takes in apprentices and loses members to retirement and accidents.', noun: 'gorm', nouns: 'gorms', Nouns: 'Gorms', period: 'term', group: 'guild',
                parameters: { initial_population: 'initial_members', maturity: 'mastery_terms', mortality_young: 'apprentice_leaving_rate', mortality_mature: 'master_leaving_rate', fertility: 'apprentice_taking_rate', max_initial_age: 'longest_initial_tenure' },
                outputs: { population: 'members', mature: 'masters', births: 'new_apprentices', deaths: 'departures' },
                states: { age: 'tenure', mature: 'master' },
            },
        ],
    },

    threshold: {
        traps: ['no_memory', 'sequential'],
        stopTime: 25,
        reportInterval: 1,
        settings: {
            base: { population: 200, ties: 4, rewiring: 0.1, max_threshold: 6, initial_adopters: 10 },
            picky: { population: 200, ties: 4, rewiring: 0.1, max_threshold: 8, initial_adopters: 10 },
            seeded: { population: 200, ties: 4, rewiring: 0.1, max_threshold: 6, initial_adopters: 20 },
        },
        individualsSetting: 'base',
        varianceSetting: 'base',
        checks: [
            { output: 'adopters', statistic: 'mean', abs: 2 },
            { output: 'adopters', statistic: 'final', abs: 2 },
            { output: 'new_adopters', statistic: 'peakIndex', abs: 0.75 },
        ],
        individualChecks: [
            { output: 'adopters', rule: 'countWhere', state: 'adopted', value: 1 },
        ],
        spec(skin, { stopTime, reportInterval }, phrasing) {
            const p = skin.parameters, o = skin.outputs, s = skin.states;
            const memory = phrasing.no_memory === 'indirect'
                ? `A ${skin.noun} adopts once everything it has seen of adopting ties, over all ${skin.period}s so far, adds up to its ${tick(s.threshold)}.`
                : `Each ${skin.period}, a ${skin.noun} that has not adopted adds to its ${tick(s.exposure)} the number of its ties that are adopters; ${tick(s.exposure)} accumulates over ${skin.period}s and is never reset. It adopts when its ${tick(s.exposure)} reaches its ${tick(s.threshold)}.`;
            const timing = phrasing.sequential === 'indirect'
                ? `Within a ${skin.period}, everyone's decisions are made at the same moment.`
                : `Every ${skin.noun} decides from the adopters as they were at the start of the ${skin.period} (synchronous updating): one that adopts during a ${skin.period} counts for its ties only from the next ${skin.period}.`;
            return [
                `${skin.setting} There are ${tick(p.population)} ${skin.nouns}, numbered 0 to ${tick(p.population)} - 1 around a ring, followed for ${stopTime} ${skin.period}s.`,
                `Ties: each ${skin.noun} is first tied to the ${tick(p.ties)} nearest others on the ring (${tick(p.ties)}/2 on each side). Then, going through the ${skin.nouns} in order and, for each, through its ties to the ${tick(p.ties)}/2 ${skin.nouns} after it on the ring, each such tie that still exists is, with probability ${tick(p.rewiring)}, moved: its far end goes to a ${skin.noun} chosen at random among those that are neither it nor already tied to it. Ties are mutual.`,
                `Each ${skin.noun} draws a ${tick(s.threshold)}, a whole number from 1 to ${tick(p.max_threshold)} with equal chances. At time 0, ${tick(p.initial_adopters)} ${skin.nouns} chosen at random have adopted; adopting is for good.`,
                `${memory} ${timing}`,
                `Outputs: ${tick(o.adopters)} is how many have adopted; ${tick(o.new_adopters)} is how many adopted during the ${skin.period} (0 at time 0).`,
                `Per ${skin.noun}: ${tick(s.adopted)} (1 or 0), ${tick(s.exposure)} and ${tick(s.threshold)}.`,
            ].join('\n');
        },
        skins: [
            {
                id: 'wemble-tool', setting: 'Wemble farmers take up a new seed drill after seeing it in use on farms they are tied to.', noun: 'wemble', nouns: 'wembles', period: 'season',
                parameters: { population: 'farm_count', ties: 'ties_per_farm', rewiring: 'distant_tie_chance', max_threshold: 'max_skepticism', initial_adopters: 'early_adopters' },
                outputs: { adopters: 'drill_users', new_adopters: 'new_drill_users' },
                states: { adopted: 'uses_drill', exposure: 'sightings', threshold: 'skepticism' },
            },
            {
                id: 'crell-dialect', setting: 'A new word spreads among crell villages: a village starts using it once it has heard it often enough from villages it trades with.', noun: 'crell village', nouns: 'crell villages', period: 'year',
                parameters: { population: 'village_count', ties: 'trade_links', rewiring: 'long_route_chance', max_threshold: 'max_conservatism', initial_adopters: 'first_users' },
                outputs: { adopters: 'villages_using', new_adopters: 'villages_switching' },
                states: { adopted: 'uses_word', exposure: 'hearings', threshold: 'conservatism' },
            },
            {
                id: 'fizz-app', setting: 'Fizz shop owners switch to a new payment app after enough of the shops they deal with have shown it to them.', noun: 'fizz shop', nouns: 'fizz shops', period: 'month',
                parameters: { population: 'shop_count', ties: 'partner_shops', rewiring: 'far_partner_chance', max_threshold: 'max_reluctance', initial_adopters: 'pilot_shops' },
                outputs: { adopters: 'shops_on_app', new_adopters: 'shops_switching' },
                states: { adopted: 'on_app', exposure: 'demos_seen', threshold: 'reluctance' },
            },
            {
                id: 'nult-rite', setting: 'Nult clans take up a new harvest rite after witnessing it enough times among the clans they intermarry with.', noun: 'nult clan', nouns: 'nult clans', period: 'harvest',
                parameters: { population: 'clan_count', ties: 'marriage_ties', rewiring: 'distant_marriage_chance', max_threshold: 'max_tradition', initial_adopters: 'founding_clans' },
                outputs: { adopters: 'clans_practicing', new_adopters: 'clans_joining' },
                states: { adopted: 'practices', exposure: 'witnessings', threshold: 'tradition' },
            },
        ],
    },

    exchange: {
        traps: ['allow_debt', 'synchronous'],
        stopTime: 200,
        reportInterval: 10,
        settings: {
            base: { population: 100, initial_holding: 5, amount: 1 },
            rich: { population: 100, initial_holding: 8, amount: 1 },
            lumpy: { population: 100, initial_holding: 5, amount: 2 },
        },
        individualsSetting: 'base',
        varianceSetting: 'base',
        checks: [
            { output: 'gini', statistic: 'final', abs: 0.005, rel: 0.04 },
            { output: 'empty_handed', statistic: 'final', abs: 1 },
            { output: 'top_tenth_share', statistic: 'final', abs: 0.005, rel: 0.04 },
        ],
        individualChecks: [
            { output: 'empty_handed', rule: 'countWhere', state: 'holding', value: 0 },
        ],
        spec(skin, { stopTime, reportInterval }, phrasing) {
            const p = skin.parameters, o = skin.outputs, s = skin.states;
            const debt = phrasing.allow_debt === 'indirect'
                ? `The ${skin.unit} are physical: nobody can hand over ${skin.unit} it does not have.`
                : `A ${skin.noun} gives only if it holds at least ${tick(p.amount)} ${skin.unit}; otherwise it gives nothing that ${skin.period}. Holdings never go below zero.`;
            const order = phrasing.synchronous === 'indirect'
                ? `The ${skin.nouns} take their turns one after another, in a new random order each ${skin.period}.`
                : `The ${skin.nouns} act one at a time, in a fresh random order each ${skin.period}; each transfer takes effect at once, so later ones in the ${skin.period} see it (asynchronous updating).`;
            return [
                `${skin.setting} There are ${tick(p.population)} ${skin.nouns}, each starting with ${tick(p.initial_holding)} ${skin.unit}, followed for ${stopTime} ${skin.period}s. No ${skin.unit} enter or leave.`,
                `Each ${skin.period}, every ${skin.noun} picks one other ${skin.noun} at random and gives it ${tick(p.amount)} ${skin.unit}. ${order} ${debt}`,
                `Outputs, every ${reportInterval} ${skin.period}s from time 0: ${tick(o.gini)} is the Gini coefficient of holdings (with holdings sorted ascending as x_1..x_n, G = 2 * sum(i * x_i) / (n * sum(x_i)) - (n + 1) / n); ${tick(o.empty_handed)} is how many hold nothing; ${tick(o.top_tenth_share)} is the share of all ${skin.unit} held by the richest tenth (the floor of n/10, at least 1).`,
                `Per ${skin.noun}: its ${tick(s.holding)}.`,
            ].join('\n');
        },
        skins: [
            {
                id: 'yot-shells', setting: 'Yots on a reef trade cowrie shells as gifts.', noun: 'yot', nouns: 'yots', period: 'day', unit: 'shells',
                parameters: { population: 'yot_count', initial_holding: 'starting_shells', amount: 'gift_size' },
                outputs: { gini: 'shell_gini', empty_handed: 'shell_less_yots', top_tenth_share: 'top_tenth_shells' },
                states: { holding: 'shells' },
            },
            {
                id: 'brim-tokens', setting: 'Brim players at a long tournament pass favor tokens to one another.', noun: 'brim player', nouns: 'brim players', period: 'round', unit: 'tokens',
                parameters: { population: 'player_count', initial_holding: 'starting_tokens', amount: 'tokens_per_pass' },
                outputs: { gini: 'token_gini', empty_handed: 'players_without_tokens', top_tenth_share: 'top_tenth_tokens' },
                states: { holding: 'tokens' },
            },
            {
                id: 'zarn-seed', setting: 'Zarn gardeners swap seed packets.', noun: 'zarn gardener', nouns: 'zarn gardeners', period: 'week', unit: 'packets',
                parameters: { population: 'gardener_count', initial_holding: 'starting_packets', amount: 'packets_per_swap' },
                outputs: { gini: 'packet_gini', empty_handed: 'gardeners_without_packets', top_tenth_share: 'top_tenth_packets' },
                states: { holding: 'packets' },
            },
            {
                id: 'kell-chips', setting: 'Kell sorters hand off chips in a game with no house.', noun: 'kell', nouns: 'kells', period: 'turn', unit: 'chips',
                parameters: { population: 'kell_count', initial_holding: 'starting_chips', amount: 'chips_per_handoff' },
                outputs: { gini: 'chip_gini', empty_handed: 'kells_without_chips', top_tenth_share: 'top_tenth_chips' },
                states: { holding: 'chips' },
            },
        ],
    },
};
