"""Individual-level versions of the abmFromSFD stock-and-flow models, used to check that category's
grading: the correct version of each must agree with the SFD's own trajectory at a large
population, and the plausible wrong one must not.

Every model steps in increments of `dt` (1/16 time unit, the SFDs' DT) and reports at whole time units.
A rate r over a step becomes the probability 1 - exp(-r * dt), unless the variant is
'euler_probability', which uses r * dt (the SFD's Euler step); both must pass.

Models (the `model` argument):
  bass         each potential adopter adopts at rate innovation + imitation * adopters / market_size
  sir          each susceptible is infected at rate contact_rate * infectivity * infected / population;
               each infected recovers at rate 1 / duration
  pipeline     arrivals at arrival_rate (Poisson per step); each stays for an Erlang-3 time with mean
               treatment_time (three stages, each left at rate 3 / treatment_time)
  sir_delay3   sir, but infected individuals recover after an Erlang-3 time with mean duration; the
               initially infected start spread evenly over the three stages

Variants:
  correct, euler_probability
  exponential  (pipeline, sir_delay3) a single stage left at rate 1 / mean: an exponential stay
"""
import math

DT = 0.0625


def prob(rate, variant):
    x = rate * DT
    return min(1.0, x) if variant == 'euler_probability' else 1.0 - math.exp(-x)


def poisson(rng, mean):
    limit = math.exp(-mean)
    k, p = 0, rng.random()
    while p > limit:
        k += 1
        p *= rng.random()
    return k


def steps(stop_time, report_interval):
    per_report = int(round(report_interval / DT))
    return int(round(stop_time / DT)), per_report


def bass(rng, stop_time, report_interval, params, variant, want_individuals):
    n = int(params['market_size'])
    p, q = float(params['innovation']), float(params['imitation'])
    adopted = [False] * n
    out = {'potential': [n], 'adopters': [0]}
    total, per = steps(stop_time, report_interval)
    for s in range(1, total + 1):
        a = sum(adopted)
        pr = prob(p + q * a / n, variant)
        for i in range(n):
            if not adopted[i] and rng.random() < pr:
                adopted[i] = True
        if s % per == 0:
            a = sum(adopted)
            out['potential'].append(n - a)
            out['adopters'].append(a)
    result = {'outputs': out}
    if want_individuals:
        result['individuals'] = [{'id': i, 'adopted': 1 if adopted[i] else 0} for i in range(n)]
    return result


def sir(rng, stop_time, report_interval, params, variant, want_individuals, erlang):
    n = int(params['population'])
    i0 = int(params['initial_infected'])
    c, b, d = float(params['contact_rate']), float(params['infectivity']), float(params['duration'])
    state = ['S'] * n
    stage = [0] * n
    for k, i in enumerate(rng.sample(range(n), i0)):
        state[i] = 'I'
        stage[i] = 1 + (k % 3)
    out = {'susceptible': [n - i0], 'infected': [i0], 'recovered': [0]}
    total, per = steps(stop_time, report_interval)
    stages = 3 if (erlang and variant != 'exponential') else 1
    p_stage = prob(stages / d, variant)
    for s in range(1, total + 1):
        infected = [i for i in range(n) if state[i] == 'I']
        p_inf = prob(c * b * len(infected) / n, variant)
        for i in range(n):
            if state[i] == 'S' and rng.random() < p_inf:
                state[i] = 'new'
        for i in infected:
            if stages == 1:
                if rng.random() < p_stage:
                    state[i] = 'R'
            else:
                if rng.random() < p_stage:
                    stage[i] += 1
                    if stage[i] > 3:
                        state[i] = 'R'
        for i in range(n):
            if state[i] == 'new':
                state[i] = 'I'
                stage[i] = 1
        if s % per == 0:
            out['susceptible'].append(state.count('S'))
            out['infected'].append(state.count('I'))
            out['recovered'].append(state.count('R'))
    result = {'outputs': out}
    if want_individuals:
        result['individuals'] = [{'id': i, 'state': state[i]} for i in range(n)]
    return result


def pipeline(rng, stop_time, report_interval, params, variant, want_individuals):
    rate, mean = float(params['arrival_rate']), float(params['treatment_time'])
    stages = 1 if variant == 'exponential' else 3
    p_stage = prob(stages / mean, variant)
    stage = []
    out = {'in_treatment': [0], 'finished': [0]}
    total, per = steps(stop_time, report_interval)
    for s in range(1, total + 1):
        arrivals = poisson(rng, rate * DT)
        for k in range(len(stage)):
            if stage[k] <= stages and rng.random() < p_stage:
                stage[k] += 1
        stage.extend([1] * arrivals)
        if s % per == 0:
            done = sum(1 for x in stage if x > stages)
            out['in_treatment'].append(len(stage) - done)
            out['finished'].append(done)
    result = {'outputs': out}
    if want_individuals:
        result['individuals'] = [{'id': k, 'status': 'finished' if x > stages else 'in_treatment'} for k, x in enumerate(stage)]
    return result


def run(model, rng, stop_time, report_interval, params, variant, want_individuals):
    if model == 'bass':
        return bass(rng, stop_time, report_interval, params, variant, want_individuals)
    if model == 'sir':
        return sir(rng, stop_time, report_interval, params, variant, want_individuals, False)
    if model == 'sir_delay3':
        return sir(rng, stop_time, report_interval, params, variant, want_individuals, True)
    if model == 'pipeline':
        return pipeline(rng, stop_time, report_interval, params, variant, want_individuals)
    raise ValueError('unknown model: ' + model)
