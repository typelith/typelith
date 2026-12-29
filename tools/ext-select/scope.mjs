export const SCOPE_DIRS = [
  'built-ins/Array', 'built-ins/String', 'built-ins/Number', 'built-ins/Math', 'built-ins/JSON',
  'built-ins/Map', 'built-ins/Set', 'built-ins/WeakMap', 'built-ins/WeakSet', 'built-ins/Promise', 'built-ins/Error', 'built-ins/NativeErrors',
  'built-ins/AggregateError', 'built-ins/Boolean', 'built-ins/isNaN', 'built-ins/isFinite',
  'built-ins/parseInt', 'built-ins/parseFloat', 'built-ins/NaN', 'built-ins/Infinity',
  'built-ins/Object/keys', 'built-ins/Object/values', 'built-ins/Object/entries',
  // Regular expressions are compiled at compile time (literals and constant `new RegExp`)
  'built-ins/RegExp',
  // H4: fixed byte buffers, DataView and numeric typed arrays.
  'built-ins/ArrayBuffer', 'built-ins/DataView', 'built-ins/TypedArray',
  'language/expressions', 'language/statements', 'language/types', 'language/literals', 'language/asi',
  'language/block-scope', 'language/computed-property-names', 'language/destructuring',
  'language/rest-parameters', 'language/white-space', 'language/comments', 'language/line-terminators',
  'language/identifiers', 'language/keywords', 'language/punctuators', 'language/reserved-words',
  'language/future-reserved-words', 'language/function-code', 'language/statementList',
  // async iteration (platform plan S0): for-await-of and async generators are under
  // language/statements and language/expressions; these two are the built-in prototypes
  'built-ins/AsyncGeneratorPrototype', 'built-ins/AsyncFromSyncIteratorPrototype',
  // Explicit resource management (`using`, `await using` are under language/statements)
  'built-ins/DisposableStack', 'built-ins/AsyncDisposableStack', 'built-ins/SuppressedError',
  // Weak references and finalization (the tests that need a collection use $262.gc / async-gc.js and stay out)
  'built-ins/WeakRef', 'built-ins/FinalizationRegistry',
];

// Feature tags (frontmatter `features:`) the subset can express. Anything else excludes the test.
export const SUPPORTED_FEATURES = new Set([
  'AggregateError', 'arrow-function', 'async-functions', 'class', 'class-fields-public',
  'class-static-fields-public', 'class-fields-private', 'class-methods-private',
  'class-static-fields-private', 'class-static-methods-private', 'coalesce-expression', 'const', 'let',
  'default-parameters', 'destructuring-assignment', 'destructuring-binding', 'error-cause',
  'exponentiation', 'for-of', 'logical-assignment-operators', 'Map', 'Set', 'numeric-separator-literal',
  'object-rest', 'object-spread', 'optional-catch-binding', 'optional-chaining', 'Promise',
  'Promise.allSettled', 'Promise.any', 'Promise.prototype.finally', 'promise-with-resolvers',
  'promise-try', 'rest-parameters', 'string-trimming', 'String.fromCodePoint', 'String.prototype.at',
  'String.prototype.endsWith', 'String.prototype.includes', 'String.prototype.isWellFormed',
  'String.prototype.toWellFormed', 'String.prototype.replaceAll', 'String.prototype.trimEnd',
  'String.prototype.trimStart', 'super', 'template', 'Array.prototype.at', 'Array.prototype.flat',
  'Array.prototype.flatMap', 'Array.prototype.includes', 'array-find-from-last', 'change-array-by-copy',
  'array-grouping', 'WeakMap', 'WeakSet', 'WeakRef', 'FinalizationRegistry', 'Object.fromEntries', 'Object.is', 'json-superset', 'well-formed-json-stringify',
  'Math.sumPrecise', 'Error.isError', 'upsert', 'set-methods', 'stable-array-sort', 'u180e',
  // sync generators and user iterables (`[Symbol.iterator]()` methods); `Symbol` and
  // `computed-property-names` are judged by the source rules (only `Symbol.iterator` and literal
  // keys are in the subset)
  'generators', 'Symbol.iterator', 'Symbol', 'computed-property-names',
  // Compile-time regular expressions
  'regexp-dotall', 'regexp-lookbehind', 'regexp-named-groups', 'regexp-unicode-property-escapes', 'regexp-v-flag',
  'regexp-duplicate-named-groups', 'regexp-modifiers', 'RegExp.escape', 'String.prototype.matchAll',
  // async generators, for-await-of and `[Symbol.asyncIterator]` (platform plan S0; the second
  // well-known symbol of the subset)
  'async-iteration', 'Symbol.asyncIterator',
  'ArrayBuffer', 'DataView', 'TypedArray',
  'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array',
  'Int32Array', 'Uint32Array', 'Float32Array', 'Float64Array',
  'DataView.prototype.setUint8', 'DataView.prototype.getInt8', 'DataView.prototype.getUint8',
  'DataView.prototype.getInt16', 'DataView.prototype.getUint16',
  'DataView.prototype.getInt32', 'DataView.prototype.getUint32',
  'DataView.prototype.getFloat32', 'DataView.prototype.getFloat64',
  'TypedArray.prototype.at', 'stable-typedarray-sort',
  // `using` / `await using`, DisposableStack / AsyncDisposableStack / SuppressedError and the well-known
  // Symbol.dispose / Symbol.asyncDispose (as member names and keys only, see isWellKnownKey)
  'explicit-resource-management',
]);

// Harness includes we provide in tools/ext-select/harness (others exclude the test).
export const SUPPORTED_INCLUDES = new Set([
  'assert.js', 'sta.js', 'compareArray.js', 'doneprintHandle.js', 'asyncHelpers.js', 'promiseHelper.js',
  'nans.js', 'decimalToHexString.js', 'tcoHelper.js', 'testTypedArray.js',
]);
