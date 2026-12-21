"""@setting@

Exchange of a conserved holding between @nouns@.

Run one simulation: python model.py < request.json > answer.json
request: {"seed": 1, "stopTime": @stopTime@, "reportInterval": @reportInterval@, "parameters": {...}, "individuals": true}
answer:  {"outputs": {name: [value at each report time]}, "individuals": [{"id": ..., ...}]}
"""
import json
import random
import sys

DEFAULTS = @defaults@


def gini(values):
    xs = sorted(values)
    n = len(xs)
    total = sum(xs)
    if total == 0:
        return 0.0
    return 2.0 * sum(i * x for i, x in enumerate(xs, start=1)) / (n * total) - (n + 1.0) / n


def run(seed, stop_time, report_interval, params, want_individuals):
    rng = random.Random(seed)
    p = dict(DEFAULTS)
    p.update(params)
    n = int(p['@param:population@'])
    amount = float(p['@param:amount@'])
    holding = [float(p['@param:initial_holding@'])] * n

    outputs = {'@out:gini@': [], '@out:empty_handed@': [], '@out:top_tenth_share@': []}

    def record():
        outputs['@out:gini@'].append(gini(holding))
        outputs['@out:empty_handed@'].append(sum(1 for x in holding if x <= 0))
        top = sorted(holding, reverse=True)[: max(1, n // 10)]
        outputs['@out:top_tenth_share@'].append(sum(top) / sum(holding))

    record()
    for t in range(1, int(stop_time) + 1):
        order = list(range(n))
        rng.shuffle(order)
        for i in order:
            j = rng.randrange(n - 1)
            if j >= i:
                j += 1
            if holding[i] >= amount:
                holding[i] -= amount
                holding[j] += amount
        if t % int(report_interval) == 0:
            record()

    answer = {'outputs': outputs}
    if want_individuals:
        answer['individuals'] = [{'id': i, '@state:holding@': holding[i]} for i in range(n)]
    return answer


if __name__ == '__main__':
    r = json.load(sys.stdin)
    json.dump(run(r['seed'], r['stopTime'], r['reportInterval'], r.get('parameters', {}), r.get('individuals', False)), sys.stdout)
