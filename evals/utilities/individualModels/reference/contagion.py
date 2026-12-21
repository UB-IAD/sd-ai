"""Contagion among randomly mixing individuals: susceptible, infectious, recovered.

Each period, every individual infectious at the start of the period meets `contacts` distinct others
chosen at random; a susceptible one met becomes infectious with probability `transmission`, and is
infectious from the next period on. Then every individual infectious at the start of the period
recovers with probability 1 - exp(-1 / duration), `duration` being the mean number of periods an
infection lasts.

Variants (formulation errors the evals plant or expect to be avoided):
  linear_recovery  recovery probability 1 / duration instead of 1 - exp(-1 / duration)
  sequential       individuals act one at a time, and one infected earlier in the period infects
                   others in the same period
"""
import math


def run(rng, stop_time, report_interval, params, variant, want_individuals):
    n = int(params['population'])
    initial = int(params['initial_infectious'])
    contacts = int(params['contacts'])
    p_trans = float(params['transmission'])
    duration = float(params['duration'])
    p_rec = (1.0 / duration) if variant == 'linear_recovery' else (1.0 - math.exp(-1.0 / duration))

    state = ['S'] * n
    for i in rng.sample(range(n), initial):
        state[i] = 'I'

    outputs = {'susceptible': [], 'infectious': [], 'recovered': []}

    def record():
        outputs['susceptible'].append(state.count('S'))
        outputs['infectious'].append(state.count('I'))
        outputs['recovered'].append(state.count('R'))

    record()
    for t in range(1, int(stop_time) + 1):
        if variant == 'sequential':
            order = list(range(n))
            rng.shuffle(order)
            for i in order:
                if state[i] != 'I':
                    continue
                for j in rng.sample([k for k in range(n) if k != i], min(contacts, n - 1)):
                    if state[j] == 'S' and rng.random() < p_trans:
                        state[j] = 'I'
            infectious = [i for i in range(n) if state[i] == 'I']
        else:
            infectious = [i for i in range(n) if state[i] == 'I']
            newly = set()
            for i in infectious:
                for j in rng.sample([k for k in range(n) if k != i], min(contacts, n - 1)):
                    if state[j] == 'S' and j not in newly and rng.random() < p_trans:
                        newly.add(j)
            for j in newly:
                state[j] = 'I'
        for i in infectious:
            if rng.random() < p_rec:
                state[i] = 'R'
        if t % int(report_interval) == 0:
            record()

    result = {'outputs': outputs}
    if want_individuals:
        result['individuals'] = [{'id': i, 'state': s} for i, s in enumerate(state)]
    return result
