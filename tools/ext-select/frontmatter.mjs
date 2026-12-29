// ---- frontmatter ------------------------------------------------------------------------------
// A small YAML subset parser, enough for test262 frontmatter: scalars, inline lists, block lists,
// block scalars (| and >) and one level of nested maps (negative: {phase, type}).
export function parseFrontmatter(src) {
  const start = src.indexOf('/*---');
  const end = start < 0 ? -1 : src.indexOf('---*/', start);
  if (start < 0 || end < 0) return { meta: {}, start: -1, end: -1 };
  const text = src.slice(start + 5, end);
  const lines = text.split(/\r?\n/);
  const meta = {};
  const indentOf = (l) => l.length - l.trimStart().length;
  const scalar = (v) => {
    v = v.trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) return v.slice(1, -1);
    return v;
  };
  const inlineList = (v) =>
    v
      .trim()
      .replace(/^\[|\]$/g, '')
      .split(',')
      .map((x) => scalar(x))
      .filter((x) => x !== '');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (indentOf(line) !== 0) continue;
    const m = /^([\w$.-]+):\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1];
    const rest = m[2].replace(/\s+#.*$/, '');
    if (rest.startsWith('[')) {
      meta[key] = inlineList(rest);
    } else if (rest === '|' || rest === '>' || rest === '|-' || rest === '>-' || rest === '|+' || rest === '>+') {
      const body = [];
      while (i + 1 < lines.length && (lines[i + 1].trim() === '' || indentOf(lines[i + 1]) > 0)) body.push(lines[++i].trim());
      meta[key] = body.join(rest.startsWith('>') ? ' ' : '\n').trim();
    } else if (rest === '') {
      // block list or nested map
      const items = [];
      const map = {};
      let isList = false;
      while (i + 1 < lines.length && (lines[i + 1].trim() === '' || indentOf(lines[i + 1]) > 0)) {
        const l = lines[++i].trim();
        if (!l) continue;
        if (l.startsWith('- ')) {
          isList = true;
          items.push(scalar(l.slice(2)));
        } else {
          const mm = /^([\w$.-]+):\s*(.*)$/.exec(l);
          if (mm) map[mm[1]] = scalar(mm[2]);
        }
      }
      meta[key] = isList ? items : map;
    } else {
      // plain scalar possibly continued on indented lines
      const parts = [rest];
      while (i + 1 < lines.length && lines[i + 1].trim() !== '' && indentOf(lines[i + 1]) > 0) parts.push(lines[++i].trim());
      meta[key] = scalar(parts.join(' '));
    }
  }
  for (const k of ['features', 'flags', 'includes']) {
    if (meta[k] === undefined) meta[k] = [];
    else if (!Array.isArray(meta[k])) meta[k] = typeof meta[k] === 'string' ? inlineList(meta[k]) : [];
  }
  return { meta, start, end: end + 5 };
}
