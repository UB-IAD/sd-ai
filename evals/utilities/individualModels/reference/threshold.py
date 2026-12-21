"""Adoption through accumulated exposure on a network.

`population` individuals sit on a ring, each tied to the `ties` nearest others (ties / 2 on each
side); each tie is then, with probability `rewiring`, moved to a randomly chosen other individual
(no self ties, no duplicates). Each individual draws a threshold uniformly from the whole numbers
1..`max_threshold`. `initial_adopters` individuals, chosen at random, start as adopters.

Each period, every individual that has not adopted adds to its exposure the number of its tied
individuals that were adopters at the start of the period, and adopts when its accumulated exposure
reaches its threshold. Every individual decides from the start-of-period adopters (synchronous).

Variants:
  no_memory   exposure is not accumulated: only this period's adopting ties count against the
              threshold
  sequential  individuals update one at a time in index order, and see adoptions made earlier in
              the same period
"""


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
                if not choices:
                    continue
                new = choices[rng.randrange(len(choices))]
                ties[i].discard(j)
                ties[j].discard(i)
                ties[i].add(new)
                ties[new].add(i)
    return [sorted(t) for t in ties]


def run(rng, stop_time, report_interval, params, variant, want_individuals):
    n = int(params['population'])
    k = int(params['ties'])
    rewiring = float(params['rewiring'])
    max_t = int(params['max_threshold'])
    initial = int(params['initial_adopters'])

    ties = build_ties(rng, n, k, rewiring)
    threshold = [rng.randint(1, max_t) for _ in range(n)]
    adopted = [False] * n
    for i in rng.sample(range(n), initial):
        adopted[i] = True
    exposure = [0] * n

    outputs = {'adopters': [], 'new_adopters': []}
    outputs['adopters'].append(sum(adopted))
    outputs['new_adopters'].append(0)

    for t in range(1, int(stop_time) + 1):
        new = 0
        if variant == 'sequential':
            for i in range(n):
                if adopted[i]:
                    continue
                exposure[i] += sum(1 for j in ties[i] if adopted[j])
                if exposure[i] >= threshold[i]:
                    adopted[i] = True
                    new += 1
        else:
            start = list(adopted)
            for i in range(n):
                if start[i]:
                    continue
                seen = sum(1 for j in ties[i] if start[j])
                if variant == 'no_memory':
                    exposure[i] = seen
                else:
                    exposure[i] += seen
                if exposure[i] >= threshold[i]:
                    adopted[i] = True
                    new += 1
        if t % int(report_interval) == 0:
            outputs['adopters'].append(sum(adopted))
            outputs['new_adopters'].append(new)

    result = {'outputs': outputs}
    if want_individuals:
        result['individuals'] = [{'id': i, 'adopted': 1 if adopted[i] else 0, 'exposure': exposure[i], 'threshold': threshold[i]} for i in range(n)]
    return result
