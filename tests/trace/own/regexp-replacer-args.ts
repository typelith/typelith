// Replacer functions get the spec's exact argument list: match, every capture
// (undefined when unset), position, string — no fixed upper bound, rest parameters see them all.
const show = (...a: unknown[]): string => `${a.length}:${a.map((x) => (x === undefined ? "-" : String(x))).join("|")}`;
console.log("a1b22c".replace(/(\d)(\d)?/g, show));
console.log("abcdefgh".replace(/(a)(b)(c)(d)(e)(f)(g)(h)/, show));
console.log("ab".replace(/(a)|(b)/g, show));
console.log("xay".replace(/a/, show), "".replace(/x*/g, show));
console.log("b😀".replace(/(.)/gu, show));

// declared parameters beyond the sixth bind to captures 6.., then position and string
console.log(
  "-abcdefghi-".replace(
    /(a)(b)(c)(d)(e)(f)(g)(h)(i)/,
    (m: string, a: unknown, b: unknown, c: unknown, d: unknown, e: unknown, f: unknown, g: unknown, h: unknown, i: unknown, pos: unknown, str: unknown) =>
      [i, h, g, f, e, d, c, b, a, pos, (str as string).length, m].join(","),
  ),
);
// a fixed prefix plus a rest parameter; extra declared parameters are undefined
console.log("x1y2".replace(/(\d)/g, (m: string, ...rest: unknown[]) => `${m}:${rest.length}:${String(rest[1])}`));
console.log("ab".replace(/a/, (m: string, pos: unknown, str: unknown, extra?: unknown) => `${m}${pos}${str}${extra === undefined}`));
console.log("a.b.c".replaceAll(/\./g, (...a: unknown[]) => String(a.length)));

// the replacer may run other regexps (and the same one) between matches
const re = /(\w)/g;
console.log("ab".replace(re, (_m: string, c: unknown, pos: unknown) => `${"zz".replace(re, "$1$1")}${c}${pos}`), re.lastIndex);
