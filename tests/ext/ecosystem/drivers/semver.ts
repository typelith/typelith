import { parse, parseRange, compare, satisfies, format } from '../../.vendor/ecosystem/semver/mod.js';

const versions = ['0.2.5', '1.2.3-beta.1', '1.2.3+build.4', '1.9.0', '2.0.0'].map(v => parse(v));
for (const text of ['^0.2', '~1.2.0', '1.x || >=2.0.0', '1.2.3 - 1.9.0', '>=1.2.3-beta.1 <2']) {
  const range = parseRange(text);
  console.log(text, versions.filter(v => satisfies(v, range)).map(v => format(v)).join(','));
}
for (const v of versions) console.log(compare(v, parse('1.2.3')));
