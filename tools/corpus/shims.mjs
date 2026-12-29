// Node reference modules with a V2 implementation. Both the hash and the loader use this set.
export const LITH_NODE_MODULES = ['cli', 'compress', 'crypto', 'ffi', 'fs', 'http', 'path', 'process', 'reflect', 'scalar', 'storage', 'test', 'worker'];

/** The stderr line a shim prints when the program calls an API it cannot map to Node (reference.mjs reports the fixture). */
export { UNMAPPED_MARK } from '../../packages/host-node/src/lith/unmapped.mjs';

/**
 * Node cannot parse the decorators or auto-accessors preserved by ESNext. Lower both with TypeScript
 * for the reference run, leaving other sources at the requested target.
 */
export function decoratorOptions(ts, text, options) {
  if (!text.includes('@') && !text.includes('accessor')) return options;
  let found = false;
  const visit = (node) => {
    if (found) return;
    if (node.kind === ts.SyntaxKind.Decorator || node.kind === ts.SyntaxKind.AccessorKeyword) found = true;
    else node.forEachChild(visit);
  };
  visit(ts.parse('decorators.ts', text));
  if (!found) return options;
  return { ...options, target: ts.ScriptTarget.ES2022 };
}
