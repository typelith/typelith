// Instrument only the inspect archive's private std copy. Even comment
// directives in ordinary std shift the DWARF lines of programs using fetch.
// Resolve the sites structurally, fail assembly on drift, and insert without
// adding lines so that stack frames still refer to the original source.
import * as ts from "../lib/typescript.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function unique(found, description) {
  if (found.length !== 1) throw new Error("Expected one inspect site for " + description + ", found " + found.length);
  return found[0];
}

function instrument(root, file, name, fields, sites, extraImport = "") {
  const path = join(root, "src", file);
  let source = readFileSync(path, "utf8");
  const tree = ts.parse(file, source);
  const cls = unique(tree.statements.filter(n => ts.isClassDeclaration(n) && n.name?.text === name), name);
  const edits = [[cls.members.pos, fields], [0, extraImport]];
  for (const [method, match, text] of sites) {
    const member = unique(cls.members.filter(n => ts.isMethodDeclaration(n) && n.name.text === method), name + "." + method);
    const statements = [];
    function visit(node) {
      if (ts.isExpressionStatement(node) && match(node.expression)) statements.push(node);
      node.forEachChild(visit);
    }
    visit(member.body);
    const site = unique(statements, name + "." + method);
    edits.push([site.getStart(tree), text]);
  }
  for (const [offset, text] of edits.sort((a, b) => b[0] - a[0])) {
    source = source.slice(0, offset) + text + source.slice(offset);
  }
  writeFileSync(path, source);
}

const property = (e, key) => ts.isPropertyAccessExpression(e) && e.expression.kind === ts.SyntaxKind.ThisKeyword && e.name.text === key;
const call = key => e => ts.isCallExpression(e) && property(e.expression, key);
const assign = (key, value) => e => ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
  property(e.left, key) && ts.isIdentifier(e.right) && e.right.text === value;

export function inspectStd(root) {
  instrument(root, "web/fetch.ts", "Response", '__requestId: string = "";', []);
  instrument(root, "web/fetch-client.ts", "__Fetch", '__previous: HttpTransfer | null = null; __requestId: string = "";', [
    ["__start", assign("__transfer", "transfer"),
      "this.__requestId = Http.inspectStart(transfer, this.__previous ?? transfer, this.__request.__redirect); this.__previous = transfer; "],
    ["__reject", call("__cancel"), "if (this.__previous !== null) this.__previous.inspectReject(); "],
    ["__head", e => ts.isBinaryExpression(e) && ts.isPropertyAccessExpression(e.left) && e.left.name.text === "__status",
      "r.__requestId = this.__requestId; "],
  ]);
  instrument(root, "web/eventsource.ts", "EventSource", '#requestId: string = "";', [
    ["#opened", assign("#state", "OPEN"), "this.#requestId = response.__requestId; "],
    ["#dispatch", call("dispatchEvent"), "Http.inspectEvent(this.#requestId, event.type, event.lastEventId, event.data as string); "],
  ], 'import { Http } from "lith:internal:system"; ');
}
