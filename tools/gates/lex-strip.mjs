// Language-aware comment / code-block strippers for repository gates (replaces ad-hoc regex stripComments copies).
// Every stripper preserves exact newline counts so 1-based line numbers remain accurate in diagnostics.

import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as ts from '../lib/typescript.mjs';


/** Find matching closing delimiter starting at `openIdx` (where `text[openIdx] === openCh`), or `-1` if unbalanced. */
export function balancedEnd(text, openIdx, openCh = '{', closeCh = '}') {
  if (text[openIdx] !== openCh) return -1;
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    if (text[i] === openCh) depth++;
    else if (text[i] === closeCh && --depth === 0) return i;
  }
  return -1;
}

/** Walk upward from `file` until `stopDir` to find the nearest enclosing directory containing `Cargo.toml`. */
export function nearestCargoDir(file, stopDir, inclusive = true) {
  let dir = dirname(file);
  while (dir.startsWith(stopDir) && (inclusive || dir !== stopDir)) {
    if (existsSync(join(dir, 'Cargo.toml'))) return dir;
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return undefined;
}

/**
 * Strip Rust line comments (`//`), nested block comments, while preserving string literals
 * (`"..."`, `b"..."`, `c"..."`, raw strings `r#"..."#`, `br#"..."#`, `cr#"..."#`) and character/lifetime tokens.
 * When `blankStrings` is true, string interiors are also blanked out (preserving newlines) so identifier scans
 * never false-positive on string contents.
 */
export function stripRustComments(src, { blankStrings = false } = {}) {
  const known = strippedRust[blankStrings ? 1 : 0];
  if (!known.has(src)) known.set(src, stripRust(src, blankStrings));
  return known.get(src);
}
const strippedRust = [new Map(), new Map()]; // gates.mjs strips the same file for several gates

function stripRust(src, blankStrings) {
  const n = src.length;
  const out = [];
  let i = 0;

  const pushBlank = (ch) => out.push(ch === '\n' ? '\n' : ' ');

  while (i < n) {
    const c = src[i];
    const next = src[i + 1];

    // Line comment
    if (c === '/' && next === '/') {
      out.push(' ', ' ');
      i += 2;
      while (i < n && src[i] !== '\n') { out.push(' '); i++; }
      continue;
    }

    // Nested block comment
    if (c === '/' && next === '*') {
      out.push(' ', ' ');
      i += 2;
      let depth = 1;
      while (i < n && depth > 0) {
        if (src[i] === '/' && src[i + 1] === '*') {
          depth++;
          out.push(' ', ' ');
          i += 2;
        } else if (src[i] === '*' && src[i + 1] === '/') {
          depth--;
          out.push(' ', ' ');
          i += 2;
        } else {
          pushBlank(src[i]);
          i++;
        }
      }
      continue;
    }

    // Raw string: r"...", r#"..."#, br#"..."#, cr#"..."#
    let rawStart = -1;
    if (c === 'r' && (next === '"' || next === '#')) rawStart = i + 1;
    else if ((c === 'b' || c === 'c') && next === 'r' && (src[i + 2] === '"' || src[i + 2] === '#')) rawStart = i + 2;
    if (rawStart >= 0) {
      let hashes = 0;
      let j = rawStart;
      while (j < n && src[j] === '#') { hashes++; j++; }
      if (src[j] === '"') {
        while (i <= j) { out.push(src[i]); i++; }
        while (i < n) {
          if (src[i] === '"') {
            let ok = true;
            for (let h = 0; h < hashes; h++) {
              if (src[i + 1 + h] !== '#') { ok = false; break; }
            }
            if (ok) {
              for (let k = 0; k <= hashes; k++) { out.push(src[i]); i++; }
              break;
            }
          }
          if (blankStrings) pushBlank(src[i]);
          else out.push(src[i]);
          i++;
        }
        continue;
      }
    }

    // Standard / byte / C string: "...", b"...", c"..."
    if (c === '"' || ((c === 'b' || c === 'c') && next === '"')) {
      if (c !== '"') { out.push(c); i++; }
      out.push('"');
      i++;
      while (i < n) {
        const sc = src[i];
        if (sc === '\\' && i + 1 < n) {
          if (blankStrings) { pushBlank(sc); pushBlank(src[i + 1]); }
          else { out.push(sc, src[i + 1]); }
          i += 2;
          continue;
        }
        if (sc === '"') { out.push('"'); i++; break; }
        if (blankStrings) pushBlank(sc);
        else out.push(sc);
        i++;
      }
      continue;
    }

    // Char literal (distinguished from lifetime 'a by closing ')
    if (c === '\'') {
      if (src[i + 1] === '\\' && i + 3 < n) {
        let end = i + 2;
        while (end < Math.min(n, i + 12) && src[end] !== '\'' && src[end] !== '\n') end++;
        if (src[end] === '\'') {
          while (i <= end) { out.push(blankStrings && i > 0 ? ' ' : src[i]); i++; }
          continue;
        }
      } else if (i + 2 < n && src[i + 2] === '\'' && src[i + 1] !== '\n') {
        out.push('\'', blankStrings ? ' ' : src[i + 1], '\'');
        i += 3;
        continue;
      }
    }

    out.push(c);
    i++;
  }
  return out.join('');
}


/**
 * Strip fenced Markdown code blocks (``` or ~~~) and inline code spans (`...`) while keeping newlines intact,
 * so Markdown link extractors do not false-positive on code examples like `arr[i](x)`.
 */
export function stripMarkdownCode(md) {
  // 1. Blank out fenced code blocks (3+ backticks or tildes at line start / list indent)
  let text = md.replace(/^[ \t]*(?:`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*(?:`{3,}|~{3,})[ \t]*$/gm, (m) =>
    m.replace(/[^\n]/g, ' '),
  );
  // 2. Blank out inline code spans (`...` or ``...``) without crossing blank lines
  text = text.replace(/(`+)([^`]|(?!\1)`)*?\1/g, (m) => m.replace(/[^\n]/g, ' '));
  return text;
}

// One gates.mjs process strips the same file for several gates (cleanup, ratchet, declPath, emit-abi, repo-boundary).
const stripped = new Map();
export function stripTsComments(text) {
  if (!text.includes('//') && !text.includes('/*')) return text;
  if (!stripped.has(text)) stripped.set(text, strip(text));
  return stripped.get(text);
}

function strip(text) {
  const K = ts.SyntaxKind;
  const scanner = ts.createScanner(false, ts.LanguageVariant.Standard, text);
  // Only the parser knows whether / starts a regexp or } resumes a template.
  // Parse lazily and tolerate diagnostics: gates also scan fragments and Go sources.
  let spans;
  function contextualEnd(start) {
    if (!spans) {
      spans = new Map();
      const source = ts.parse('input.ts', text);
      function visit(node) {
        if (node.kind === K.RegularExpressionLiteral || node.kind === K.TemplateMiddle || node.kind === K.TemplateTail) {
          spans.set(node.getStart(source), node.end);
        } else {
          node.forEachChild(visit);
        }
      }
      visit(source);
    }
    return spans.get(start);
  }

  let result = '', cursor = 0;
  let sawTemplateHead = false;
  for (let kind = ts.nextToken(scanner); kind !== K.EndOfFile; kind = ts.nextToken(scanner)) {
    if (kind === K.TemplateHead) sawTemplateHead = true;
    if (kind === K.SlashToken || kind === K.SlashEqualsToken || (sawTemplateHead && kind === K.CloseBraceToken)) {
      const end = contextualEnd(scanner.getTokenStart());
      if (end !== undefined) scanner.resetTokenState(end);
    } else if (kind === K.SingleLineCommentTrivia || kind === K.MultiLineCommentTrivia) {
      result += text.slice(cursor, scanner.getTokenStart()) + scanner.getTokenText().replace(/[^\r\n\u2028\u2029]/g, ' ');
      cursor = scanner.getTokenEnd();
    }
  }
  return result + text.slice(cursor);
}
