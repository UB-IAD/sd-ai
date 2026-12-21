"""@setting@

A @group@ of @nouns@ that age, reproduce and die.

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
    n0 = int(p['@param:initial_population@'])
    maturity = int(p['@param:maturity@'])
    p_die_young = 1.0 - math.exp(-float(p['@param:mortality_young@']))
    p_die_mature = 1.0 - math.exp(-float(p['@param:mortality_mature@']))
    p_birth = 1.0 - math.exp(-float(p['@param:fertility@']))
    oldest = int(p['@param:max_initial_age@'])

    members = [{'id': i, 'age': rng.randint(0, oldest)} for i in range(n0)]
    next_id = n0

    outputs = {'@out:population@': [], '@out:mature@': [], '@out:births@': [], '@out:deaths@': []}

    def record(births, deaths):
        outputs['@out:population@'].append(len(members))
        outputs['@out:mature@'].append(sum(1 for m in members if m['age'] >= maturity))
        outputs['@out:births@'].append(births)
        outputs['@out:deaths@'].append(deaths)

    record(0, 0)
    for t in range(1, int(stop_time) + 1):
        deaths = 0
        for m in list(members):
            p_die = p_die_young if m['age'] < maturity else p_die_mature
            if rng.random() < p_die:
                members.remove(m)
                deaths += 1

        newborns = []
        for m in members:
            if m['age'] >= maturity and rng.random() < p_birth:
                newborns.append({'id': next_id, 'age': 0})
                next_id += 1
        for m in members:
            m['age'] += 1
        members.extend(newborns)

        if t % int(report_interval) == 0:
            record(len(newborns), deaths)

    answer = {'outputs': outputs}
    if want_individuals:
        answer['individuals'] = [{'id': m['id'], '@state:age@': m['age'], '@state:mature@': 1 if m['age'] >= maturity else 0} for m in members]
    return answer


if __name__ == '__main__':
    r = json.load(sys.stdin)
    json.dump(run(r['seed'], r['stopTime'], r['reportInterval'], r.get('parameters', {}), r.get('individuals', False)), sys.stdout)
