// Recognize the Sputnik exec template by its declarations and uses. Split only
// private, non-escaping metadata. Leave the array, all comparisons (including
// instanceof Array), messages and capture loop at their original positions.
import * as ts from "../lib/typescript.mjs";

export function matchEdits(sf, edits) {
  const expected = "__expected", actual = "__executed";
  const metadata = new Map([["index", "$expectedIndex"], ["input", "$expectedInput"]]);
  const declarations = sf.statements.filter(ts.isVariableStatement).flatMap(s => [...s.declarationList.declarations]);
  const array = declarations.find(d => d.name.text === expected)?.initializer;
  const exec = declarations.find(d => d.name.text === actual)?.initializer;
  if (!array || !ts.isArrayLiteralExpression(array) || !exec || !ts.isCallExpression(exec) ||
      !ts.isPropertyAccessExpression(exec.expression) || exec.expression.name.text !== "exec") return;
  const names = new Set(), changes = [], guards = [];
  const assigned = new Set(), declared = new Set();
  function unsafe(n) {
    if (!ts.isIdentifier(n)) return n.forEachChild(unsafe);
    names.add(n.text);
    const p = n.parent;
    if (n.text === actual && ts.isPropertyAccessExpression(p) && p.name.text === "length") {
      const call = p.parent;
      if (ts.isCallExpression(call) && call.arguments[0] === p && call.expression.getText() === "assert.sameValue" &&
          ts.isExpressionStatement(call.parent) && call.parent.parent === sf) guards.push(call.parent.getStart());
    }
    if (n.text !== expected || p.initializer === array) return;
    // Global exec tests assign a fresh array for each successive match.
    if (ts.isBinaryExpression(p) && p.left === n && p.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isArrayLiteralExpression(p.right) && ts.isExpressionStatement(p.parent) && p.parent.parent === sf) {
      assigned.clear();
      return;
    }
    if (ts.isElementAccessExpression(p) && p.expression === n) {
      const call = p.parent;
      return !ts.isIdentifier(p.argumentExpression) || p.argumentExpression.text !== "index" ||
        !ts.isCallExpression(call) || call.arguments[1] !== p || call.expression.getText() !== "assert.sameValue";
    }
    if (!ts.isPropertyAccessExpression(p) || p.expression !== n) return true;
    const key = p.name.text, op = p.parent;
    if (key === "length" || (key === "push" && ts.isCallExpression(op) && op.expression === p)) return;
    if (!metadata.has(key)) return true;
    let text = metadata.get(key);
    if (ts.isBinaryExpression(op) && op.left === p) {
      if (op.operatorToken.kind !== ts.SyntaxKind.EqualsToken || assigned.has(key) ||
          !ts.isExpressionStatement(op.parent) || op.parent.parent !== sf) return true;
      if (!declared.has(key)) text = "let " + text;
      assigned.add(key);
      declared.add(key);
    } else if (!assigned.has(key) || !ts.isCallExpression(op) || op.arguments[1] !== p ||
        op.expression.getText() !== "assert.sameValue") return true;
    changes.push({ start: p.getStart(), end: p.end, text });
  }
  if (unsafe(sf) || assigned.size !== metadata.size || !guards.length || [...metadata.values()].some(n => names.has(n))) return;
  edits.push(...changes);
  for (const start of guards) edits.push({ start, end: start, text: 'if (__executed === null) throw new Test262Error("expected a match");\n' });
}

// Infer from the call's receiver and (for reductions) its seed. The callback's
// own implicit-any return can otherwise cause TS to infer an any accumulator.
// Share only the library input between cases.
const options = { strict: true, lib: ["lib.es5.d.ts"], types: [], target: ts.ScriptTarget.ESNext };
const CASE = "/ext-select/case.ts";
const methods = new Set(["every", "some", "filter", "map", "forEach", "reduce", "reduceRight", "find", "findIndex"]);

const isSequence = d => ts.isIdentifier(d.name) && d.initializer && ts.isArrayLiteralExpression(d.initializer) && !d.initializer.elements.length;
const isCallback = fn => ts.isFunctionDeclaration(fn) && fn.name && fn.parameters.length && fn.parameters.every(p =>
  ts.isIdentifier(p.name) && !p.type && !p.initializer && !p.dotDotDotToken);

export function arrayEdits(sf, edits, promiseHelper) {
  // Only these declarations can get a type, so only names spelled like them are worth a program and a question to its checker.
  const names = new Set(sf.statements.filter(isCallback).map(fn => fn.name.text));
  if (promiseHelper) for (const s of sf.statements.filter(ts.isVariableStatement))
    for (const d of s.declarationList.declarations) if (isSequence(d)) names.add(d.name.text);
  function possibleCall(n) {
    if (promiseHelper && ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "checkSequence") return true;
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) &&
        methods.has(n.expression.name.text) && n.arguments.length && ts.isIdentifier(n.arguments[0]) && names.has(n.arguments[0].text)) return true;
    return n.forEachChild(possibleCall);
  }
  if (!names.size || !possibleCall(sf)) return;
  using project = ts.createProgram([CASE], options, { virtual: { [CASE]: sf.text } });
  const { program, checker } = project;
  const file = program.getSourceFile(CASE);
  const asked = [];
  (function collect(n) {
    if (ts.isIdentifier(n) && (names.has(n.text) || n.text === "checkSequence")) asked.push(n);
    n.forEachChild(collect);
  })(file);
  const answers = checker.getSymbolAtLocation(asked), symbols = new Map(asked.map((n, i) => [n, answers[i]]));
  const callbacks = new Map();
  // An initially empty array written from several promise callbacks evolves
  // to any[]. Only type a private sequence whose pushes prove its element type.
  const sequences = new Map();
  for (const fn of file.statements) {
    if (promiseHelper && ts.isVariableStatement(fn)) {
      for (const d of fn.declarationList.declarations) {
        if (isSequence(d)) sequences.set(symbols.get(d.name), { name: d.name, pushed: false, checked: false });
      }
    }
    if (isCallback(fn)) callbacks.set(symbols.get(fn.name), { fn, calls: [] });
  }
  function signature(arg) {
    const call = arg.parent;
    if (!ts.isCallExpression(call) || call.arguments[0] !== arg || !ts.isPropertyAccessExpression(call.expression)) return;
    const method = call.expression.name.text;
    if (!methods.has(method)) return;
    const array = checker.getTypeAtLocation(call.expression.expression);
    if (!checker.isArrayType(array)) return;
    const element = array.getNumberIndexType();
    if (!element) return;
    const types = [element, checker.getNumberType(), array];
    if (method === "reduce" || method === "reduceRight") {
      const seed = call.arguments[1];
      if (seed && ts.isSpreadElement(seed)) return;
      types.unshift(seed ? checker.getBaseTypeOfLiteralType(checker.getTypeAtLocation(seed)) : element);
    }
    const names = types.map(t => checker.typeToString(t, file, ts.TypeFormatFlags.NoTruncation));
    if (names.some(t => /\b(any|never|unknown)\b|\.\.\./.test(t))) return;
    return names;
  }
  function visit(n) {
    if (ts.isIdentifier(n) && names.has(n.text)) {
      // In { steps } the property symbol differs from the escaping value.
      const symbol = ts.isShorthandPropertyAssignment(n.parent)
        ? checker.getShorthandAssignmentValueSymbol(n.parent) : symbols.get(n);
      const candidate = callbacks.get(symbol);
      if (candidate && candidate.fn.name !== n) candidate.calls.push(signature(n));
      const seq = sequences.get(symbol);
      if (seq && seq.name !== n) {
        const p = n.parent, call = p.parent;
        if (ts.isCallExpression(p) && p.arguments[0] === n && ts.isIdentifier(p.expression) &&
            p.expression.text === "checkSequence" && !symbols.get(p.expression)) seq.checked = true;
        else if (ts.isPropertyAccessExpression(p) && p.expression === n && p.name.text === "push" &&
            ts.isCallExpression(call) && call.expression === p && call.arguments.length && call.arguments.every(ts.isNumericLiteral)) seq.pushed = true;
        else if (!(ts.isPropertyAccessExpression(p) && p.expression === n && p.name.text === "length")) sequences.delete(symbol);
      }
    }
    n.forEachChild(visit);
  }
  visit(file);
  for (const { name, pushed, checked } of sequences.values()) {
    if (pushed && checked) edits.push({ start: name.end, end: name.end, text: ": number[]" });
  }
  for (const { fn, calls } of callbacks.values()) {
    const [params] = calls;
    if (!params || params.length < fn.parameters.length ||
        calls.some(c => !c || c.length !== params.length || c.some((t, i) => t !== params[i]))) continue;
    fn.parameters.forEach((p, i) => edits.push({ start: p.name.end, end: p.name.end, text: ": " + params[i] }));
  }
}
