// D-Bus interface descriptions (the XML `lith bindgen dbus` reads) are what a service reports of itself or are written by us from
// the public documentation. The files projects ship are theirs: most are under the LGPL or the GPL.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tracked } from './tracked.mjs';

const THEIRS = /\b[AL]?GPL|General Public License|SPDX-|\bCopyright\b/i;

/** What is wrong with a description, or undefined. */
export function copiedDescription(text) {
  if (!/<interface\s+name=/.test(text)) return undefined;
  const found = THEIRS.exec(text);
  return found === null ? undefined : `line ${text.slice(0, found.index).split('\n').length} says "${found[0]}": write the description from the public documentation, with the members we use`;
}

export function checkDbusDescriptions(root) {
  return tracked(root).filter(f => f.endsWith('.xml')).flatMap(f => {
    const problem = copiedDescription(readFileSync(join(root, f), 'utf8'));
    return problem === undefined ? [] : [`${f} ${problem}`];
  });
}
