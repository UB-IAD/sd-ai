"""Exchange of a conserved holding between individuals.

`population` individuals each start with `initial_holding` units. Each period, every individual in
a fresh random order picks one other individual at random and, if it holds at least `amount` units,
gives that many units to it. Holdings are never negative and the total is conserved.

Outputs: the Gini coefficient of holdings, the number holding nothing, and the share of all units
held by the richest tenth.

Variants:
  allow_debt   the giver gives whatever it holds, going below zero
  synchronous  every individual decides from holdings at the start of the period, and all transfers
               are then applied together (a giver can pass on units it no longer has, and go
               below zero)
"""


def gini(values):
    xs = sorted(values)
    n = len(xs)
    total = sum(xs)
    if total == 0:
        return 0.0
    lo = min(xs)
    if lo < 0:
        xs = [x - lo for x in xs]
        total = sum(xs)
    cum = 0.0
    for i, x in enumerate(xs, start=1):
        cum += i * x
    return (2.0 * cum) / (n * total) - (n + 1.0) / n


def run(rng, stop_time, report_interval, params, variant, want_individuals):
    n = int(params['population'])
    w0 = float(params['initial_holding'])
    amount = float(params['amount'])
    holding = [w0] * n

    outputs = {'gini': [], 'empty_handed': [], 'top_tenth_share': []}

    def record():
        outputs['gini'].append(gini(holding))
        outputs['empty_handed'].append(sum(1 for h in holding if h <= 0))
        top = sorted(holding, reverse=True)[: max(1, n // 10)]
        total = sum(holding)
        outputs['top_tenth_share'].append(sum(top) / total if total else 0.0)

    record()
    for t in range(1, int(stop_time) + 1):
        order = list(range(n))
        rng.shuffle(order)
        if variant == 'synchronous':
            start = list(holding)
            delta = [0.0] * n
            for i in order:
                j = rng.randrange(n - 1)
                if j >= i:
                    j += 1
                if start[i] >= amount:
                    delta[i] -= amount
                    delta[j] += amount
            holding = [h + d for h, d in zip(holding, delta)]
        else:
            for i in order:
                j = rng.randrange(n - 1)
                if j >= i:
                    j += 1
                if variant == 'allow_debt' or holding[i] >= amount:
                    holding[i] -= amount
                    holding[j] += amount
        if t % int(report_interval) == 0:
            record()

    result = {'outputs': outputs}
    if want_individuals:
        result['individuals'] = [{'id': i, 'holding': holding[i]} for i in range(n)]
    return result
