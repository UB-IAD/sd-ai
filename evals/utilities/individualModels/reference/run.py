"""Runs the evals' reference models: one JSON object on stdin, one on stdout.

stdin:  {"mechanic": "contagion", "variant": "correct", "requests": [
          {"seed": 1, "stopTime": 50, "reportInterval": 1, "parameters": {...}, "individuals": false}, ...]}
stdout: {"answers": [{"outputs": {...}, "individuals": [...]?}, ...]}

Standard library only, so the references depend on no modeling library.
"""
import importlib
import json
import os
import random
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
MECHANICS = {'contagion', 'relocation', 'colony', 'threshold', 'exchange'}
# The individual-level versions of abmFromSFD's stock-and-flow models: "sfd:<model>".
SFD_MODELS = {'bass', 'sir', 'pipeline', 'sir_delay3'}


def main():
    job = json.load(sys.stdin)
    mechanic = job['mechanic']
    sys.path.insert(0, HERE)
    if mechanic.startswith('sfd:') and mechanic[4:] in SFD_MODELS:
        module = importlib.import_module('fromsfd')
        call = lambda rng, r: module.run(mechanic[4:], rng, r['stopTime'], r['reportInterval'], r['parameters'], job['variant'], bool(r.get('individuals')))
    elif mechanic in MECHANICS:
        module = importlib.import_module(mechanic)
        call = lambda rng, r: module.run(rng, r['stopTime'], r['reportInterval'], r['parameters'], job['variant'], bool(r.get('individuals')))
    else:
        raise SystemExit('unknown mechanic: ' + mechanic)
    answers = []
    for r in job['requests']:
        answers.append(call(random.Random(int(r['seed'])), r))
    json.dump({'answers': answers}, sys.stdout)


if __name__ == '__main__':
    main()
