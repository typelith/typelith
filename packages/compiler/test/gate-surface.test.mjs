import assert from 'node:assert/strict';
import test from 'node:test';
import { stripTsComments as stripComments } from '../../../tools/gates/lex-strip.mjs';

test('block delimiters in separate strings cannot hide intervening code', () => {
  const code = 'const a="/*"; const b=1; const c="*/";';
  assert.equal(stripComments(code), code);
});

test('escaped quotes and literal line markers do not hide the rest of the line', () => {
  const code = String.raw`const a = 'it\'s // here'; const b = "\"/*x*/"; import("./b");`;
  assert.equal(stripComments(code), code);
});

test('a real comment can immediately follow a string, colon, or template', () => {
  const code = '"a"//x\r\nlabel://y\n`b`//z';
  assert.equal(stripComments(code), '"a"   \r\nlabel:   \n`b`   ');
});

test('nested templates keep raw text but strip comments in substitution expressions', () => {
  const code = 'const t = `// \\` \\${ /*raw*/ ${ {x: `/* ${ "}" /*a*/ + 1 } //`}.x //b\n} /*end*/`;';
  assert.equal(stripComments(code), code.replace('/*a*/', '     ').replace('//b', '   '));
});

test('regex character classes, escaped slashes and division next to comments', () => {
  const code = String.raw`if (ok) /[/*"']/.test(s); const x = n / /*div*/ /a\//.exec(s).length;`;
  assert.equal(stripComments(code), code.replace('/*div*/', '       '));
});

test('line comments cannot start block comments and block comments keep line breaks', () => {
  assert.equal(stripComments('a // /*\nb /*\r\n*/ c'), 'a      \nb   \r\n   c');
});
