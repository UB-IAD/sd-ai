"""@setting@

Contagion among randomly mixing @nouns@.

Run one simulation: python model.py < request.json > answer.json
request: {"seed": 1, "stopTime": @stopTime@, "reportInterval": @reportInterval@, "parameters": {...}, "individuals": true}
answer:  {"outputs": {name: [value at each report time]}, "individuals": [{"id": ..., ...}]}
"""
import json
import math
import random
import sys

DEFAULTS = @defaults@


def run(seed, stop_time, report_interval, params, want_individuals):
    rng = random.Random(seed)
    p = dict(DEFAULTS)
    p.update(params)
    n = int(p['@param:population@'])
    initial = int(p['@param:initial_infectious@'])
    contacts = int(p['@param:contacts@'])
    p_trans = float(p['@param:transmission@'])
    duration = float(p['@param:duration@'])
    p_recover = 1.0 - math.exp(-1.0 / duration)

    state = ['@value:state:S@'] * n
    for i in rng.sample(range(n), initial):
        state[i] = '@value:state:I@'

    outputs = {'@out:susceptible@': [], '@out:infectious@': [], '@out:recovered@': []}

    def record():
        outputs['@out:susceptible@'].append(state.count('@value:state:S@'))
        outputs['@out:infectious@'].append(state.count('@value:state:I@'))
        outputs['@out:recovered@'].append(state.count('@value:state:R@'))

    record()
    for t in range(1, int(stop_time) + 1):
        infectious = [i for i in range(n) if state[i] == '@value:state:I@']
        newly = set()
        for i in infectious:
            others = [k for k in range(n) if k != i]
            for j in rng.sample(others, min(contacts, n - 1)):
                if state[j] == '@value:state:S@' and j not in newly and rng.random() < p_trans:
                    newly.add(j)
        for j in newly:
            state[j] = '@value:state:I@'
        for i in infectious:
            if rng.random() < p_recover:
                state[i] = '@value:state:R@'
        if t % int(report_interval) == 0:
            record()

    answer = {'outputs': outputs}
    if want_individuals:
        answer['individuals'] = [{'id': i, '@state:state@': s} for i, s in enumerate(state)]
    return answer


if __name__ == '__main__':
    r = json.load(sys.stdin)
    json.dump(run(r['seed'], r['stopTime'], r['reportInterval'], r.get('parameters', {}), r.get('individuals', False)), sys.stdout)
