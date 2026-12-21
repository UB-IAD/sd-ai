"""@setting@

Relocation of two kinds of @nouns@ on a wrapping grid.

Run one simulation: python model.py < request.json > answer.json
request: {"seed": 1, "stopTime": @stopTime@, "reportInterval": @reportInterval@, "parameters": {...}, "individuals": true}
answer:  {"outputs": {name: [value at each report time]}, "individuals": [{"id": ..., ...}]}
"""
import json
import random
import sys

DEFAULTS = @defaults@

NEIGHBOR_OFFSETS = [(-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1)]


def run(seed, stop_time, report_interval, params, want_individuals):
    rng = random.Random(seed)
    p = dict(DEFAULTS)
    p.update(params)
    w = int(p['@param:width@'])
    h = int(p['@param:height@'])
    count = int(p['@param:individuals@'])
    share_first = float(p['@param:share_first_kind@'])
    tolerance = float(p['@param:tolerance@'])

    cells = [(x, y) for x in range(w) for y in range(h)]
    first_kind = int(round(count * share_first))
    pos, kind, grid = {}, {}, {}
    for i, c in enumerate(rng.sample(cells, count)):
        pos[i] = c
        kind[i] = '@value:kind:A@' if i < first_kind else '@value:kind:B@'
        grid[c] = i

    def neighbors(c):
        x, y = c
        found = []
        for dx, dy in NEIGHBOR_OFFSETS:
            j = grid.get(((x + dx) % w, (y + dy) % h))
            if j is not None:
                found.append(j)
        return found

    def like_share(i):
        ns = neighbors(pos[i])
        if not ns:
            return 1.0
        return sum(1 for j in ns if kind[j] == kind[i]) / len(ns)

    def content(i):
        return like_share(i) >= tolerance

    outputs = {'@out:discontent@': [], '@out:similarity@': [], '@out:moves@': []}

    def record(moves):
        outputs['@out:discontent@'].append(sum(1 for i in range(count) if not content(i)))
        outputs['@out:similarity@'].append(sum(like_share(i) for i in range(count)) / count)
        outputs['@out:moves@'].append(moves)

    record(0)
    for t in range(1, int(stop_time) + 1):
        order = list(range(count))
        rng.shuffle(order)
        moves = 0
        for i in order:
            if not content(i):
                empty = [c for c in cells if c not in grid]
                target = empty[rng.randrange(len(empty))]
                del grid[pos[i]]
                grid[target] = i
                pos[i] = target
                moves += 1
        if t % int(report_interval) == 0:
            record(moves)

    answer = {'outputs': outputs}
    if want_individuals:
        answer['individuals'] = [{'id': i, '@state:kind@': kind[i], '@state:content@': 1 if content(i) else 0} for i in range(count)]
    return answer


if __name__ == '__main__':
    r = json.load(sys.stdin)
    json.dump(run(r['seed'], r['stopTime'], r['reportInterval'], r.get('parameters', {}), r.get('individuals', False)), sys.stdout)
