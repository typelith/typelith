// Validate actual stack output; a discovery listing alone is never evidence.
import { readFileSync } from 'node:fs';
import { tracked } from './tracked.mjs';

export const records = JSON.parse(readFileSync(new URL('./acceptance.json', import.meta.url)));

export function checkRecords(tree, assignments) {
  const tracked = new Set(tree);
  const issues = new Set();
  for (const record of records) {
    const { issue, stack, test } = record;
    if (!Number.isInteger(issue) || issues.has(issue)) throw Error('Duplicate or invalid issue ' + issue);
    issues.add(issue);
    for (const key of ['entry', 'producer', 'consumer', 'test'])
      if (!tracked.has(record[key])) throw Error('Untracked evidence path: ' + record[key]);
    for (const key of ['tier', 'observable', 'before', 'stack'])
      if (!record[key]?.trim()) throw Error('Incomplete evidence for #' + issue + ': ' + key);
    if (!assignments[stack]?.includes(test) || !(record.cases > 0)) {
      throw Error('No matching assignment for ' + test);
    }
  }
}

export function checkResults(record, lines) {
  const results = lines.filter(line => line.startsWith('RESULT ')).map(line => JSON.parse(line.slice(7)))
    .filter(row => row.file === record.test);
  if (results.length !== 1 || results[0].success !== true || !(results[0].passed >= record.cases) ||
      results[0].skipped || results[0].todo || results[0].cancelled || results[0].failed)
    throw Error('Missing or failed evidence for ' + record.test);
}

if (import.meta.main) {
  if (process.argv.length < 3) throw Error('usage: node tools/gates/acceptance.mjs <full-log>...');
  const lines = process.argv.slice(2).flatMap(path => readFileSync(path, 'utf8').split(/\r?\n/));
  const assignments = {};
  for (const line of lines) {
    const match = /^ASSIGN (\S+) (.+)$/.exec(line);
    if (match) (assignments[match[1]] ??= []).push(match[2]);
  }
  checkRecords(tracked(process.cwd()), assignments);
  for (const record of records) {
    checkResults(record, lines);
    console.log('PASS', JSON.stringify(record));
  }
}
