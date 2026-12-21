"""A colony of individuals that age, reproduce and die, one period at a time.

Each individual has an age in periods. Each period, every individual alive at the start of the period
dies with probability 1 - exp(-mortality) (`mortality_young` below `maturity` periods of age,
`mortality_mature` from then on); then every mature individual still alive gives birth to one
newborn (age 0) with probability 1 - exp(-fertility); then the survivors age by one period.
Newborns join after the period's deaths and births, so they neither die nor give birth in the
period they are born, and they do not age in it.

Variants:
  linear_rates      probabilities equal to the rates themselves (mortality, fertility), capped at 1
  skip_after_death  removing a dead individual from the list while going through it skips the one
                    after it, which escapes death that period
  newborns_act      newborns join at once and can die in the period they are born
"""
import math


def run(rng, stop_time, report_interval, params, variant, want_individuals):
    n0 = int(params['initial_population'])
    maturity = int(params['maturity'])
    m_young = float(params['mortality_young'])
    m_mature = float(params['mortality_mature'])
    fert = float(params['fertility'])
    max_initial_age = int(params['max_initial_age'])

    def prob(rate):
        return min(1.0, rate) if variant == 'linear_rates' else 1.0 - math.exp(-rate)

    p_dy, p_dm, p_b = prob(m_young), prob(m_mature), prob(fert)

    next_id = 0
    colony = []
    for _ in range(n0):
        colony.append({'id': next_id, 'age': rng.randint(0, max_initial_age)})
        next_id += 1

    outputs = {'population': [], 'mature': [], 'births': [], 'deaths': []}

    def record(births, deaths):
        outputs['population'].append(len(colony))
        outputs['mature'].append(sum(1 for a in colony if a['age'] >= maturity))
        outputs['births'].append(births)
        outputs['deaths'].append(deaths)

    record(0, 0)
    for t in range(1, int(stop_time) + 1):
        deaths = 0
        newborns = []
        if variant == 'skip_after_death':
            i = 0
            while i < len(colony):
                a = colony[i]
                p = p_dy if a['age'] < maturity else p_dm
                if rng.random() < p:
                    colony.pop(i)
                    deaths += 1
                    i += 1  # the bug: the one now at i is never looked at
                else:
                    i += 1
        elif variant == 'newborns_act':
            pass
        else:
            survivors = []
            for a in colony:
                p = p_dy if a['age'] < maturity else p_dm
                if rng.random() < p:
                    deaths += 1
                else:
                    survivors.append(a)
            colony = survivors

        if variant == 'newborns_act':
            # births first, newborns joining at once, then deaths over everyone
            for a in list(colony):
                if a['age'] >= maturity and rng.random() < p_b:
                    colony.append({'id': next_id, 'age': 0})
                    next_id += 1
                    newborns.append(None)
            survivors = []
            for a in colony:
                p = p_dy if a['age'] < maturity else p_dm
                if rng.random() < p:
                    deaths += 1
                else:
                    survivors.append(a)
            colony = survivors
            births = len(newborns)
            for a in colony:
                a['age'] += 1
        else:
            for a in colony:
                if a['age'] >= maturity and rng.random() < p_b:
                    newborns.append({'id': next_id, 'age': 0})
                    next_id += 1
            births = len(newborns)
            for a in colony:
                a['age'] += 1
            colony.extend(newborns)

        if t % int(report_interval) == 0:
            record(births, deaths)

    result = {'outputs': outputs}
    if want_individuals:
        result['individuals'] = [{'id': a['id'], 'age': a['age'], 'mature': 1 if a['age'] >= maturity else 0} for a in colony]
    return result
