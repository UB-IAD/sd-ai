/**
 * The bugs abmErrorFixing plants in its starting models, as exact edits of the templates in
 * starting/ (each `find` occurs exactly once in its template; tests/evals/categories/
 * abmErrorFixing.test.js checks it), and the code bugs among them that are not also formulation
 * traps of their mechanic, whose reference behavior keys.json carries as a variant (BUG_VARIANTS).
 *
 * @module categories/abmData/bugs
 */

export const BUG_VARIANTS = {
    colony: ['skip_after_death'],
};

/** mechanic -> bug id -> language -> [[find, replace], ...] */
export const CODE_BUGS = {
    contagion: {
        linear_recovery: {
            python: [['p_recover = 1.0 - math.exp(-1.0 / duration)', 'p_recover = 1.0 / duration']],
            r: [['p_recover <- 1 - exp(-1 / duration)', 'p_recover <- 1 / duration']],
        },
    },
    relocation: {
        four_neighbors: {
            python: [['NEIGHBOR_OFFSETS = [(-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1)]', 'NEIGHBOR_OFFSETS = [(-1, 0), (0, -1), (0, 1), (1, 0)]']],
            r: [['NEIGHBOR_OFFSETS <- rbind(c(-1, -1), c(-1, 0), c(-1, 1), c(0, -1), c(0, 1), c(1, -1), c(1, 0), c(1, 1))', 'NEIGHBOR_OFFSETS <- rbind(c(-1, 0), c(0, -1), c(0, 1), c(1, 0))']],
        },
    },
    colony: {
        skip_after_death: {
            python: [['        for m in list(members):\n            p_die', '        for m in members:\n            p_die']],
            r: [['        deaths <- deaths + 1\n      } else {\n        i <- i + 1\n      }', '        deaths <- deaths + 1\n      }\n      i <- i + 1']],
        },
        linear_rates: {
            python: [
                ["p_die_young = 1.0 - math.exp(-float(p['@param:mortality_young@']))", "p_die_young = float(p['@param:mortality_young@'])"],
                ["p_die_mature = 1.0 - math.exp(-float(p['@param:mortality_mature@']))", "p_die_mature = float(p['@param:mortality_mature@'])"],
                ["p_birth = 1.0 - math.exp(-float(p['@param:fertility@']))", "p_birth = float(p['@param:fertility@'])"],
            ],
            r: [
                ['p_die_young <- 1 - exp(-as.numeric(p[["@param:mortality_young@"]]))', 'p_die_young <- as.numeric(p[["@param:mortality_young@"]])'],
                ['p_die_mature <- 1 - exp(-as.numeric(p[["@param:mortality_mature@"]]))', 'p_die_mature <- as.numeric(p[["@param:mortality_mature@"]])'],
                ['p_birth <- 1 - exp(-as.numeric(p[["@param:fertility@"]]))', 'p_birth <- as.numeric(p[["@param:fertility@"]])'],
            ],
        },
    },
    threshold: {
        no_memory: {
            python: [['exposure[i] += sum(', 'exposure[i] = sum(']],
            r: [['exposure[i] <- exposure[i] + sum(', 'exposure[i] <- sum(']],
        },
    },
    exchange: {
        allow_debt: {
            python: [['            if holding[i] >= amount:\n                holding[i] -= amount\n                holding[j] += amount', '            holding[i] -= amount\n            holding[j] += amount']],
            r: [['      if (holding[i] >= amount) {\n        holding[i] <- holding[i] - amount\n        holding[j] <- holding[j] + amount\n      }', '      holding[i] <- holding[i] - amount\n      holding[j] <- holding[j] + amount']],
        },
    },
};
