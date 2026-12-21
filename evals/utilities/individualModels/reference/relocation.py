"""Relocation on a grid: two kinds of individuals, each content when at least `tolerance` of its
occupied neighboring cells hold its own kind (an individual with no neighbors is content).

The grid is `width` x `height` and wraps at the edges (a torus). Neighbors are the eight surrounding
cells. Each period every individual, in a fresh random order, checks whether it is content given
the grid as it stands at that moment, and if not moves to an empty cell chosen at random.

Variants:
  four_neighbors  neighbors are only the four cells sharing an edge
  synchronous     every individual decides from the grid as it stood at the start of the period;
                  then the discontent ones move, in random order
"""


def run(rng, stop_time, report_interval, params, variant, want_individuals):
    w = int(params['width'])
    h = int(params['height'])
    count = int(params['individuals'])
    share_a = float(params['share_first_kind'])
    tolerance = float(params['tolerance'])

    cells = [(x, y) for x in range(w) for y in range(h)]
    placed = rng.sample(cells, count)
    n_a = int(round(count * share_a))
    pos = {}
    kind = {}
    grid = {}
    for i, c in enumerate(placed):
        pos[i] = c
        kind[i] = 'A' if i < n_a else 'B'
        grid[c] = i

    if variant == 'four_neighbors':
        offsets = [(1, 0), (-1, 0), (0, 1), (0, -1)]
    else:
        offsets = [(dx, dy) for dx in (-1, 0, 1) for dy in (-1, 0, 1) if (dx, dy) != (0, 0)]

    def neighbors(c):
        x, y = c
        out = []
        for dx, dy in offsets:
            nx, ny = x + dx, y + dy
            nx %= w
            ny %= h
            j = grid.get((nx, ny))
            if j is not None:
                out.append(j)
        return out

    def like_share(i):
        ns = neighbors(pos[i])
        if not ns:
            return 1.0
        return sum(1 for j in ns if kind[j] == kind[i]) / len(ns)

    def content(i):
        return like_share(i) >= tolerance

    def move(i):
        empty = [c for c in cells if c not in grid]
        target = empty[rng.randrange(len(empty))]
        del grid[pos[i]]
        grid[target] = i
        pos[i] = target

    outputs = {'discontent': [], 'similarity': [], 'moves': []}

    def record(moves):
        outputs['discontent'].append(sum(1 for i in range(count) if not content(i)))
        outputs['similarity'].append(sum(like_share(i) for i in range(count)) / count)
        outputs['moves'].append(moves)

    record(0)
    for t in range(1, int(stop_time) + 1):
        order = list(range(count))
        rng.shuffle(order)
        moves = 0
        if variant == 'synchronous':
            movers = [i for i in order if not content(i)]
            for i in movers:
                move(i)
                moves += 1
        else:
            for i in order:
                if not content(i):
                    move(i)
                    moves += 1
        if t % int(report_interval) == 0:
            record(moves)

    result = {'outputs': outputs}
    if want_individuals:
        result['individuals'] = [{'id': i, 'kind': kind[i], 'content': 1 if content(i) else 0} for i in range(count)]
    return result
