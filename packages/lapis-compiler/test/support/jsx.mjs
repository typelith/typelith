import { fileURLToPath } from 'node:url';
import * as ts from '../../../../tools/lib/typescript.mjs';
import { transform } from '../../dist/lapis-compiler/src/transform.js';

// Web lowering erases types. Check attributes on the original TSX against
// the same public declarations a consumer of the built package sees.
export function diagnostics(url, text) {
  const file = fileURLToPath(url);
  const options = {
    strict: true, skipLibCheck: true, types: [], noEmit: true,
    target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.NodeNext,
    jsx: ts.JsxEmit.ReactJSX, jsxImportSource: '@lapisui/core',
    // as tsconfig.json: @typelith/compiler sources (fe/spec/resources) import their siblings by .ts
    rewriteRelativeImportExtensions: true,
  };
  const { program } = ts.createProgram([file], options, { virtual: { [file]: text } });
  return [...program.getProgramDiagnostics(), ...program.getSyntacticDiagnostics(), ...program.getGlobalDiagnostics(), ...program.getSemanticDiagnostics()];
}

const flat = d => [d.text, ...(d.messageChain ?? []).map(flat)].join('\n');

export function jsxDiagnostics(text) {
  return diagnostics(new URL('../../../lapis/attributes.tsx', import.meta.url), text)
    .map(flat);
}

export async function webComponent(text) {
  const runtime = new URL('../../../lapis/dist/jsx-runtime.js', import.meta.url).href;
  const compilerRuntime = new URL('../../../lapis/dist/compiler-runtime-web.js', import.meta.url).href;
  const { code } = transform({ text, file: 'component.tsx', options: { runtime, compilerRuntime } });
  return (await import('data:text/javascript,' + encodeURIComponent(code))).default;
}
