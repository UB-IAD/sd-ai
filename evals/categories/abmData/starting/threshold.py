"""@setting@

Adoption through accumulated exposure on a ring network with rewired ties.

Run one simulation: python model.py < request.json > answer.json
request: {"seed": 1, "stopTime": @stopTime@, "reportInterval": @reportInterval@, "parameters": {...}, "individuals": true}
answer:  {"outputs": {name: [value at each report time]}, "individuals": [{"id": ..., ...}]}
"""
import json
import random
import sys

DEFAULTS = @defaults@


def build_ties(rng, n, k, rewiring):
    ties = [set() for _ in range(n)]
    for i in range(n):
        for d in range(1, k // 2 + 1):
            j = (i + d) % n
            ties[i].add(j)
            ties[j].add(i)
    for i in range(n):
        for d in range(1, k // 2 + 1):
            j = (i + d) % n
            if j in ties[i] and rng.random() < rewiring:
                choices = [c for c in range(n) if c != i and c not in ties[i]]
                if choices:
                    new = choices[rng.randrange(len(choices))]
                    ties[i].discard(j)
                    ties[j].discard(i)
                    ties[i].add(new)
                    ties[new].add(i)
    return [sorted(t) for t in ties]


def run(seed, stop_time, report_interval, params, want_individuals):
    rng = random.Random(seed)
    p = dict(DEFAULTS)
    p.update(params)
    n = int(p['@param:population@'])
    ties = build_ties(rng, n, int(p['@param:ties@']), float(p['@param:rewiring@']))
    threshold = [rng.randint(1, int(p['@param:max_threshold@'])) for _ in range(n)]
    adopted = [False] * n
    for i in rng.sample(range(n), int(p['@param:initial_adopters@'])):
        adopted[i] = True
    exposure = [0] * n

    outputs = {'@out:adopters@': [sum(adopted)], '@out:new_adopters@': [0]}
    for t in range(1, int(stop_time) + 1):
        at_start = list(adopted)
        new = 0
        for i in range(n):
            if at_start[i]:
                continue
            exposure[i] += sum(1 for j in ties[i] if at_start[j])
            if exposure[i] >= threshold[i]:
                adopted[i] = True
                new += 1
        if t % int(report_interval) == 0:
            outputs['@out:adopters@'].append(sum(adopted))
            outputs['@out:new_adopters@'].append(new)

    answer = {'outputs': outputs}
    if want_individuals:
        answer['individuals'] = [{'id': i, '@state:adopted@': 1 if adopted[i] else 0, '@state:exposure@': exposure[i], '@state:threshold@': threshold[i]} for i in range(n)]
    return answer


if __name__ == '__main__':
    r = json.load(sys.stdin)
    json.dump(run(r['seed'], r['stopTime'], r['reportInterval'], r.get('parameters', {}), r.get('individuals', False)), sys.stdout)
