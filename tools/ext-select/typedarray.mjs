// Derived from tc39/test262 harness/testTypedArray.js, Copyright (C) 2015 André Bargull.
// BSD 3-Clause licence (tools/ext-select/LICENSE).
// Static specialization of testTypedArray.js at the pinned test262 revision.
// Constructor objects are not first-class values in the Typelith subset. Keep
// factory-major order, constructor order, callback scopes, and argument filters.
import * as ts from '../lib/typescript.mjs';

const floats = ['Float64Array', 'Float32Array'];
const ints = ['Int32Array', 'Int16Array', 'Int8Array', 'Uint32Array', 'Uint16Array', 'Uint8Array'];
const lists = new Map([
  ['floatArrayConstructors', floats], ['nonClampedIntArrayConstructors', ints],
  ['intArrayConstructors', [...ints, 'Uint8ClampedArray']],
  ['typedArrayConstructors', [...floats, ...ints, 'Uint8ClampedArray']],
]);
const factories = [
  ['passthrough', ['passthrough']], ['array', ['arraylike']],
  ['arraylike', ['arraylike']], ['iterable', ['iterable']], ['arraybuffer', ['arraybuffer']],
];
const features = new Set(['passthrough', 'arraylike', 'iterable', 'arraybuffer', 'resizable', 'immutable']);
const fail = message => { throw new Error(`testTypedArray.js: ${message}`); };
const absent = n => !n || n.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(n) && n.text === 'undefined');
function constructors(n) {
  if (absent(n)) return lists.get('typedArrayConstructors');
  if (ts.isIdentifier(n) && lists.has(n.text)) return lists.get(n.text);
  if (ts.isArrayLiteralExpression(n)) return n.elements.map(e => {
    if (!ts.isIdentifier(e) || !lists.get('typedArrayConstructors').includes(e.text)) fail('unsupported constructor');
    return e.text;
  });
  if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'concat') {
    return [...constructors(n.expression.expression), ...n.arguments.flatMap(constructors)];
  }
  fail('constructor list must be static');
}
function filter(n) {
  if (absent(n)) return null;
  if (!ts.isArrayLiteralExpression(n)) fail('factory filter must be a literal array');
  return n.elements.map(e => {
    if (!ts.isStringLiteral(e) || !features.has(e.text)) fail('unknown factory feature');
    return e.text;
  });
}

export function expandTypedArrayHarness(source, notes = new Set(), prelude = '') {
  // A checker resolves parameter references, including captured references, without
  // accidentally replacing shadowed locals, property names or string literals.
  const files = { '/typedarray.js': source, '/typedarray-harness.ts': prelude };
  using project = ts.createProgram(Object.keys(files), { noLib: true, allowJs: true, types: [] }, { virtual: files, isolated: true });
  const { program, checker } = project;
  const sf = program.getSourceFile('/typedarray.js');
  const identifiers = [];
  (function collect(n) {
    if (ts.isIdentifier(n)) identifiers.push(n);
    n.forEachChild(collect);
  })(sf);
  const symbols = checker.getSymbolAtLocation(identifiers), known = new Map(identifiers.map((n, i) => [n, symbols[i]]));
  function symbolAt(node) {
    if (!known.has(node)) known.set(node, checker.getSymbolAtLocation(node));
    return known.get(node);
  }
  // Array-like objects must have a fixed shape in this subset. Infer a shape
  // where the factory input has a literal length; retain the faithful dynamic
  // implementation otherwise, so the compiler reports TSS1009 rather than
  // silently substituting an iterable/array for an array-like object.
  function staticValue(node, seen = new Set()) {
    if (!node) return undefined;
    if (ts.isNumericLiteral(node)) return Number(node.text);
    if (ts.isArrayLiteralExpression(node) && !node.elements.some(ts.isSpreadElement)) return { length: node.elements.length };
    if (ts.isParenthesizedExpression(node)) return staticValue(node.expression, seen);
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'length') return staticValue(node.expression, seen)?.length;
    if (ts.isObjectLiteralExpression(node)) {
      const prop = node.properties.find(p => ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === 'length');
      const length = prop ? staticValue(prop.initializer, seen) : undefined;
      if (typeof length === 'number' && length >= 0) return { length: Math.floor(length) };
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'Array' && node.expression.name.text === 'from') {
      const value = staticValue(node.arguments[0], seen);
      if (typeof value === 'object') return value;
    }
    if (ts.isIdentifier(node)) {
      const sym = symbolAt(node);
      if (!sym || seen.has(sym)) return undefined;
      const decl = sym.valueDeclaration?.resolve();
      if (!decl || !ts.isVariableDeclaration(decl)) return undefined;
      return staticValue(decl.initializer, new Set([...seen, sym]));
    }
    if (ts.isBinaryExpression(node)) {
      const a = staticValue(node.left, seen), b = staticValue(node.right, seen);
      if (typeof a !== 'number' || typeof b !== 'number') return undefined;
      switch (node.operatorToken.kind) {
        case ts.SyntaxKind.PlusToken: return a + b;
        case ts.SyntaxKind.MinusToken: return a - b;
        case ts.SyntaxKind.AsteriskToken: return a * b;
      }
    }
    return undefined;
  }
  function primitiveLiteral(node) {
    if (ts.isNumericLiteral(node)) return Number(node.text);
    if (ts.isIdentifier(node) && !symbolAt(node)) {
      if (node.text === 'NaN') return NaN;
      if (node.text === 'Infinity') return Infinity;
    }
    if (ts.isPrefixUnaryExpression(node)) {
      const value = primitiveLiteral(node.operand);
      if (typeof value === 'number') {
        if (node.operator === ts.SyntaxKind.MinusToken) return -value;
        if (node.operator === ts.SyntaxKind.PlusToken) return value;
      }
    }
    return undefined;
  }
  const used = new Set();
  // The text of `node`, with every node that `replace` answers for written as its answer.
  function rewrite(node, replace) {
    let out = '', at = node === sf ? 0 : node.getStart(sf);
    const visit = n => {
      const text = replace(n);
      if (text === undefined) n.forEachChild(child => { visit(child); });
      else {
        out += source.slice(at, n.getStart(sf)) + text;
        at = n.end;
      }
    };
    visit(node);
    return out + source.slice(at, node.end);
  }
  const text = rewrite(sf, n => {
    if (!ts.isCallExpression(n) || !ts.isIdentifier(n.expression) || n.expression.text !== 'testWithTypedArrayConstructors') return undefined;
    const [cb, selected, include, exclude] = n.arguments;
    if (n.arguments.length > 4 || !cb || !(ts.isFunctionExpression(cb) || ts.isArrowFunction(cb)) || cb.modifiers?.length || cb.asteriskToken || cb.parameters.length > 2 || cb.parameters.some(p => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken)) {
      fail('requires a synchronous inline callback with at most two simple parameters');
    }
    const ctors = constructors(selected), inc = filter(include), exc = filter(exclude);
    const chosen = factories.filter(([, tags]) => (!inc || inc.some(t => tags.includes(t))) && !exc?.some(t => tags.includes(t)));
    if (!chosen.length) fail('no supported argument factories match (resizable/immutable buffers are outside the subset)');
    const symbols = cb.parameters.map(p => symbolAt(p.name));
    const isFactoryCall = node => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && symbols[1] && symbolAt(node.expression) === symbols[1] && node.arguments.length === 1;
    const calls = [];
    for (const [kind] of chosen) for (const ctor of ctors) {
      const resolvedCtor = node => {
        if (!ts.isIdentifier(node)) return null;
        if (symbols[0] && symbolAt(node) === symbols[0]) return ctor;
        return lists.get('typedArrayConstructors').includes(node.text) ? node.text : null;
      };
      const replace = node => {
        // Every factory passes these primitives through unchanged. Specialize
        // them before any array/buffer type boundary, which would otherwise
        // introduce a checked cast for a deliberately non-object value.
        if (isFactoryCall(node)) {
          const value = primitiveLiteral(node.arguments[0]);
          if (typeof value === 'number' && !(value >= 0 && value < 9007199254740992)) return node.arguments[0].getText(sf);
        }
        if (kind === 'arraylike' && isFactoryCall(node)) {
          const value = staticValue(node.arguments[0]);
          const length = typeof value === 'number' ? Math.floor(value) : value?.length;
          if (Number.isInteger(length) && length >= 0 && length <= 1024) {
            const name = `$ta_arraylike_${length}`;
            used.add(name);
            return `${name}(${rewrite(node.arguments[0], replace)})`;
          }
        }
        if (ts.isBinaryExpression(node) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(node.operatorToken.kind)) {
          const left = resolvedCtor(node.left), right = resolvedCtor(node.right);
          if (left && right) return String((left === right) === (node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken));
        }
        if (ts.isPropertyAccessExpression(node) && node.name.text === 'name' && resolvedCtor(node.expression)) {
          return JSON.stringify(resolvedCtor(node.expression));
        }
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.arguments.length === 1) {
          const name = node.expression.text, arg = resolvedCtor(node.arguments[0]);
          if (arg && name === 'isFloatTypedArrayConstructor') return String(floats.includes(arg));
          if (arg && name === 'floatTypedArrayConstructorPrecision') {
            if (!floats.includes(arg)) fail('precision called with a non-float constructor');
            return arg === 'Float32Array' ? '"single"' : '"double"';
          }
        }
        if (ts.isShorthandPropertyAssignment(node)) {
          const sym = checker.getShorthandAssignmentValueSymbol(node);
          if (symbols[0] && sym === symbols[0]) return `${node.name.text}: ${ctor}`;
          if (symbols[1] && sym === symbols[1]) fail('factory used as an object property');
        }
        if (ts.isIdentifier(node)) {
          const sym = symbolAt(node);
          if (symbols[0] && sym === symbols[0]) return ctor;
          if (symbols[1] && sym === symbols[1]) {
            const name = kind === 'arraybuffer' ? `$ta_${kind}_${ctor}` : kind === 'array' ? '$ta_arrayArg' : `$ta_${kind}`;
            used.add(name);
            return name;
          }
        }
        return undefined;
      };
      const body = rewrite(cb.body, replace);
      // A direct call preserves return / var / closure scope for each callback invocation.
      calls.push(ts.isFunctionExpression(cb) ? `(function ${cb.name?.text ?? ''}() ${body})()` : `(() => ${body})()`);
    }
    notes.add('testTypedArray.js: static nine-constructor × fixed-buffer factory expansion (no resizable/immutable)');
    // `void` preserves the upstream call's undefined result, and starts a statement safely without a semicolon before it.
    return `void (${calls.join(',\n')})`;
  });
  const helpers = [`
function $ta_compareValue(value: ArrayLike<unknown>, index: number): unknown {
  if (Array.isArray(value)) return value[index];
  ${lists.get('typedArrayConstructors').map(ctor => `if (value instanceof ${ctor}) return value[index];`).join('\n  ')}
  throw new Test262Error("compareArray expects an Array or a numeric TypedArray in the static subset");
}`];
  if (used.has('$ta_passthrough')) helpers.push('function $ta_passthrough<T>(value: T): T { return value; }');
  if ([...used].some(n => n !== '$ta_passthrough')) {
    helpers.push(`
// These harness-only casts model JavaScript coercion inputs (including "0"
// elements and invalid primitives), preserving the values passed to the constructor.
function $ta_array(value: unknown): unknown[] {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) {
    const n = Number(value);
    if (!(n >= 0 && n < 9007199254740992)) return value as unknown[];
    return Array.from({ length: n }, () => "0");
  }
  return Array.from(value as Iterable<unknown> | ArrayLike<unknown>);
}`);
  }
  if (used.has('$ta_arrayArg')) helpers.push(`
function $ta_arrayArg(value: unknown): ArrayLike<number> {
  return $ta_array(value) as unknown as ArrayLike<number>;
}`);
  if (used.has('$ta_arraylike')) helpers.push(`
function $ta_arraylike(value: unknown): ArrayLike<number> {
  const arr = $ta_array(value);
  if (arr === null || (typeof arr !== "object" && typeof arr !== "function")) return arr as unknown as ArrayLike<number>;
  const obj: { length: number; [index: number]: unknown } = { length: arr.length };
  for (let i = 0; i < obj.length; i++) obj[i] = arr[i]!;
  return obj as unknown as ArrayLike<number>;
}`);
  for (const name of used) if (/^\$ta_arraylike_\d+$/.test(name)) {
    const length = Number(name.slice('$ta_arraylike_'.length));
    const props = Array.from({ length }, (_, i) => `${JSON.stringify(String(i))}: arr[${i}]!`).join(', ');
    helpers.push(`
function ${name}(value: unknown): ArrayLike<number> {
  const arr = $ta_array(value);
  if (arr === null || (typeof arr !== "object" && typeof arr !== "function")) return arr as unknown as ArrayLike<number>;
  if (arr.length !== ${length}) throw new Error("testTypedArray.js: data-dependent array-like length is outside the static subset");
  return { length: arr.length${props ? ', ' + props : ''} } as unknown as ArrayLike<number>;
}`);
  }
  if (used.has('$ta_iterable')) helpers.push(`
function $ta_iterable(value: unknown): Iterable<number> {
  const src = $ta_array(value);
  if (src === null || (typeof src !== "object" && typeof src !== "function")) return src as unknown as Iterable<number>;
  return { [Symbol.iterator]() { return src[Symbol.iterator](); } } as unknown as Iterable<number>;
}`);
  for (const name of used) if (name.startsWith('$ta_arraybuffer_')) helpers.push(`
function ${name}(value: unknown): ArrayBufferLike {
  const arr = $ta_array(value);
  if (arr === null || (typeof arr !== "object" && typeof arr !== "function")) return arr as unknown as ArrayBufferLike;
  return new ${name.slice('$ta_arraybuffer_'.length)}(arr as unknown as ArrayLike<number>).buffer;
}`);
  return helpers.join('\n') + '\n' + text;
}

// Use the same length / SameValue loop, dispatching indexed reads to concrete
// view types: arbitrary ArrayLike dynamic member access is outside the subset.
export function typedArrayAssertHarness(source) {
  return source.replaceAll('readonly unknown[]', 'ArrayLike<unknown>')
    .replace('$isSameValue(b[i], a[i])', '$isSameValue($ta_compareValue(b, i), $ta_compareValue(a, i))');
}
