/**
 * The starting models of abmErrorFixing: the templates in starting/ (one per mechanic and
 * language), filled with a skin's names and, for a planted bug, edited by it (bugs.js).
 *
 * @module categories/abmData/starting
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { MECHANICS } from '../../utilities/individualModels/mechanics.js';
import { CODE_BUGS } from './bugs.js';

const here = path.dirname(fileURLToPath(import.meta.url));

/** The formats starting models come in: a language, its template's extension and the file it is given as. */
export const FORMATS = {
    python: { extension: 'py', file: 'models/model.py' },
    r: { extension: 'R', file: 'models/model.R' },
};

const template = (mechanic, format) => fs.readFileSync(path.join(here, 'starting', `${mechanic}.${FORMATS[format].extension}`), 'utf8');

const defaultsLiteral = function(format, names, base) {
    const entries = Object.entries(base).map(([g, v]) => [names[g], v]);
    if (format === 'python') return `{${entries.map(([n, v]) => `'${n}': ${v}`).join(', ')}}`;
    return `list(${entries.map(([n, v]) => `${n} = ${v}`).join(', ')})`;
};

/**
 * Apply a bug's edits to a template, each `find` required to occur exactly once.
 * @param {string} text The template
 * @param {Array<[string, string]>} edits
 * @returns {string}
 */
export const applyEdits = function(text, edits) {
    let out = text;
    for (const [find, replace] of edits) {
        const count = out.split(find).length - 1;
        if (count !== 1) throw new Error(`a bug's edit occurs ${count} times, not once: ${find.slice(0, 80)}`);
        out = out.replace(find, () => replace);
    }
    return out;
};

/**
 * A starting model's source.
 * @param {string} mechanic
 * @param {Object} skin One of the mechanic's skins
 * @param {string} format A key of FORMATS
 * @param {string|null} bug A key of CODE_BUGS[mechanic], or null for a correct model
 * @returns {string}
 */
export const renderStarting = function(mechanic, skin, format, bug) {
    const m = MECHANICS[mechanic];
    let text = template(mechanic, format);
    if (bug) text = applyEdits(text, CODE_BUGS[mechanic][bug][format]);
    const base = m.settings[Object.keys(m.settings)[0]];
    text = text.replaceAll('@defaults@', defaultsLiteral(format, skin.parameters, base));
    text = text.replace(/@param:(\w+)@/g, (_, g) => skin.parameters[g]);
    text = text.replace(/@out:(\w+)@/g, (_, g) => skin.outputs[g]);
    text = text.replace(/@state:(\w+)@/g, (_, g) => skin.states[g]);
    text = text.replace(/@value:(\w+):(\w+)@/g, (_, s, v) => skin.values[s][v]);
    text = text.replaceAll('@setting@', skin.setting).replaceAll('@nouns@', skin.nouns).replaceAll('@group@', skin.group ?? 'group');
    text = text.replaceAll('@stopTime@', String(m.stopTime)).replaceAll('@reportInterval@', String(m.reportInterval));
    if (/@\w[\w:]*@/.test(text)) throw new Error(`unfilled placeholder in ${mechanic}.${format}: ${text.match(/@\w[\w:]*@/)[0]}`);
    return text;
};

/** Every format's starting files for a case, as setup.files takes them (without `format`, which the harness adds). */
export const startingModels = (mechanic, skin, bug) => Object.fromEntries(Object.keys(FORMATS).map((format) => [
    format, [{ path: FORMATS[format].file, content: renderStarting(mechanic, skin, format, bug) }],
]));
