#!/usr/bin/env node
// Node-API symbol table (NAPI_VERSION 10): ONE source list, everything else generated.
//
//   node tools/codegen/napi-gen.mjs --derive <include dir>   re-derive the source list from node_api.h (clang -E)
//   node tools/codegen/napi-gen.mjs                          render the Rust table and the three linker export lists from it
//   node tools/codegen/napi-gen.mjs --check                  fail when a rendered file differs from the checked-in one
//
// The source list is crates/lith-core/src/napi/node_api_v8.json: every `NAPI_EXTERN` declaration the official headers make
// visible at NAPI_VERSION=8 (145 `napi_*`), plus the version hook `node_api_module_get_api_version_v1` and the ten
// `node_api_*` that NAPI_VERSION 9 and 10 add (sharp declares 9, better-sqlite3 declares 10).
// Rendered from it:
//   crates/lith-core/src/napi/symbols.rs            the force-pull anchor table and one signature assertion per symbol
//   crates/lith-core/src/napi/exports/napi.elf.list the `--dynamic-list` for ld.lld / GNU ld
//   crates/lith-core/src/napi/exports/napi.macos.sym `-exported_symbols_list` for ld64 (leading underscore)
//   crates/lith-core/src/napi/exports/napi.win.def  the PE export directory (`/DEF:`)
import { options } from "../lib/cli.mjs";
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const DIR = join(ROOT, 'crates/lith-core/src/napi');
export const SOURCE = join(DIR, 'node_api_v8.json');

/** The eight groups; every derived symbol belongs to exactly one. */
export const GROUPS = [
  ['module', 19, ['napi_module_register', 'node_api_module_get_api_version_v1', 'node_api_get_module_file_name', 'napi_get_version',
    'napi_get_node_version', 'napi_get_last_error_info', 'napi_open_handle_scope', 'napi_close_handle_scope',
    'napi_open_escapable_handle_scope', 'napi_close_escapable_handle_scope', 'napi_escape_handle', 'napi_get_instance_data',
    'napi_set_instance_data', 'napi_add_env_cleanup_hook', 'napi_remove_env_cleanup_hook', 'napi_add_async_cleanup_hook',
    'napi_remove_async_cleanup_hook', 'napi_get_uv_event_loop', 'napi_run_script']],
  ['value', 41, ['napi_get_undefined', 'napi_get_null', 'napi_get_boolean', 'napi_get_global', 'napi_typeof', 'napi_strict_equals',
    'napi_coerce_to_bool', 'napi_coerce_to_number', 'napi_coerce_to_object', 'napi_coerce_to_string', 'napi_create_int32',
    'napi_create_uint32', 'napi_create_int64', 'napi_create_double', 'napi_create_bigint_int64', 'napi_create_bigint_uint64',
    'napi_create_bigint_words', 'napi_create_string_utf8', 'napi_create_string_utf16', 'napi_create_string_latin1',
    'napi_create_symbol', 'napi_create_external', 'napi_get_value_bool', 'napi_get_value_int32', 'napi_get_value_uint32',
    'napi_get_value_int64', 'napi_get_value_double', 'napi_get_value_bigint_int64', 'napi_get_value_bigint_uint64',
    'napi_get_value_bigint_words', 'napi_get_value_string_utf8', 'napi_get_value_string_utf16', 'napi_get_value_string_latin1',
    'napi_get_value_external', 'napi_adjust_external_memory', 'node_api_symbol_for', 'node_api_create_external_string_latin1',
    'node_api_create_external_string_utf16', 'node_api_create_property_key_latin1', 'node_api_create_property_key_utf8',
    'node_api_create_property_key_utf16']],
  ['object', 26, ['napi_create_object', 'napi_get_prototype', 'napi_create_array', 'napi_create_array_with_length',
    'napi_get_array_length', 'napi_is_array', 'napi_create_date', 'napi_is_date', 'napi_get_date_value', 'napi_get_property_names',
    'napi_get_all_property_names', 'napi_set_property', 'napi_get_property', 'napi_has_property', 'napi_delete_property',
    'napi_has_own_property', 'napi_set_named_property', 'napi_get_named_property', 'napi_has_named_property', 'napi_set_element',
    'napi_get_element', 'napi_has_element', 'napi_delete_element', 'napi_define_properties', 'napi_object_freeze',
    'napi_object_seal']],
  ['bytes', 18, ['napi_create_buffer', 'napi_create_buffer_copy', 'napi_create_external_buffer', 'napi_is_buffer',
    'napi_get_buffer_info', 'napi_create_arraybuffer', 'napi_create_external_arraybuffer', 'napi_is_arraybuffer',
    'napi_get_arraybuffer_info', 'napi_detach_arraybuffer', 'napi_is_detached_arraybuffer', 'napi_create_typedarray',
    'napi_is_typedarray', 'napi_get_typedarray_info', 'napi_create_dataview', 'napi_is_dataview', 'napi_get_dataview_info', 'node_api_create_buffer_from_arraybuffer']],
  ['function', 7, ['napi_create_function', 'napi_call_function', 'napi_get_cb_info', 'napi_get_new_target', 'napi_define_class',
    'napi_new_instance', 'napi_instanceof']],
  ['error', 14, ['napi_throw', 'napi_throw_error', 'napi_throw_type_error', 'napi_throw_range_error', 'napi_is_error',
    'napi_create_error', 'napi_create_type_error', 'napi_create_range_error', 'napi_is_exception_pending',
    'napi_get_and_clear_last_exception', 'napi_fatal_error', 'napi_fatal_exception', 'node_api_create_syntax_error', 'node_api_throw_syntax_error']],
  ['wrap', 11, ['napi_wrap', 'napi_unwrap', 'napi_remove_wrap', 'napi_type_tag_object', 'napi_check_object_type_tag',
    'napi_add_finalizer', 'napi_create_reference', 'napi_delete_reference', 'napi_reference_ref', 'napi_reference_unref',
    'napi_get_reference_value']],
  ['async', 20, ['napi_create_promise', 'napi_resolve_deferred', 'napi_reject_deferred', 'napi_is_promise',
    'napi_create_async_work', 'napi_delete_async_work', 'napi_queue_async_work', 'napi_cancel_async_work', 'napi_async_init',
    'napi_async_destroy', 'napi_make_callback', 'napi_open_callback_scope', 'napi_close_callback_scope',
    'napi_create_threadsafe_function', 'napi_get_threadsafe_function_context', 'napi_call_threadsafe_function',
    'napi_acquire_threadsafe_function', 'napi_release_threadsafe_function', 'napi_unref_threadsafe_function',
    'napi_ref_threadsafe_function']],
];
export const NAPI_COUNT = 145;
export const NODE_API_COUNT = 11;

/** Remove every `__attribute__((...))` (balanced parentheses). */
function stripAttributes(text) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const at = text.indexOf('__attribute__', i);
    if (at < 0) { out += text.slice(i); break; }
    out += text.slice(i, at);
    let j = text.indexOf('(', at);
    let depth = 0;
    for (; j < text.length; j++) {
      if (text[j] === '(') depth++;
      else if (text[j] === ')' && --depth === 0) { j++; break; }
    }
    i = j;
  }
  return out;
}

function parseParam(raw, where) {
  const text = raw.replace(/\s+/g, ' ').trim();
  if (text.includes('(')) throw new Error(`${where}: function-pointer parameter ${text} (needs a typedef)`);
  const m = /^(.*?)([A-Za-z_]\w*)$/.exec(text);
  if (!m) throw new Error(`${where}: cannot parse parameter ${text}`);
  const type = m[1].replace(/\s*\*\s*/g, '*').replace(/\bstruct\s+/g, '').trim();
  return { name: m[2], type };
}

/** Every prototype of a `(napi|node_api)_*` function in preprocessed header text. */
export function prototypes(text) {
  const out = new Map();
  for (const decl of stripAttributes(text).split(';')) {
    const flat = decl.replace(/\s+/g, ' ').trim();
    if (flat.startsWith('typedef') || !/\b(?:napi|node_api)_\w+\s*\(/.test(flat)) continue;
    const m = /^(?:extern )?(.*?)\b((?:napi|node_api)_\w+) ?\((.*)\)$/.exec(flat.replace(/^.*[{}]\s*/, ''));
    if (!m) continue;
    const params = m[3].trim() === 'void' || m[3].trim() === '' ? [] : m[3].split(',').map((p) => parseParam(p, m[2]));
    out.set(m[2], { name: m[2], ret: m[1].replace(/\s*\*\s*/g, '*').trim(), params });
  }
  return out;
}

function preprocess(include, version) {
  const tmp = mkdtempSync(join(tmpdir(), 'napi-gen-'));
  try {
    const tu = join(tmp, 'tu.c');
    writeFileSync(tu, '#include <node_api.h>\n');
    const clang = process.env.LITH_LLVM ? join(process.env.LITH_LLVM, 'clang') : 'clang';
    return execFileSync(clang, ['-E', '-P', `-DNAPI_VERSION=${version}`, '-I', include, tu], { encoding: 'utf8', maxBuffer: 1 << 26 });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** The source list from the official headers in `include` (node_api.h, js_native_api.h). */
export function derive(include) {
  const v8 = prototypes(preprocess(include, 8));
  const v10 = prototypes(preprocess(include, 10));
  const header = readFileSync(join(include, 'node_api.h'), 'utf8');
  // NAPI_MODULE_INIT defines `int32_t NODE_API_MODULE_GET_API_VERSION(void)`; the base name is a header macro.
  if (!/#define NODE_API_MODULE_GET_API_VERSION_BASE node_api_module_get_api_version_v\b/.test(header)) {
    throw new Error('node_api.h no longer defines NODE_API_MODULE_GET_API_VERSION_BASE');
  }
  // Everything NAPI_VERSION 9 and 10 add is node_api_*; the version hook is a macro in the header.
  const extensions = new Map([
    ['node_api_module_get_api_version_v1', { name: 'node_api_module_get_api_version_v1', ret: 'int32_t', params: [], since: 'NAPI_MODULE_INIT' }],
    ...[...v10].filter(([name]) => !v8.has(name)).map(([name, s]) => [name, { ...s, since: 'NAPI_VERSION 9 / 10' }]),
  ]);
  for (const name of v8.keys()) if (!name.startsWith('napi_')) throw new Error(`unexpected node_api_* at NAPI_VERSION=8: ${name}`);
  const group = new Map(GROUPS.flatMap(([g, , names]) => names.map((n) => [n, g])));
  const symbols = [...v8.values(), ...extensions.values()].map((s) => {
    const g = group.get(s.name);
    if (!g) throw new Error(`${s.name}: in node_api.h but in no group here`);
    return { name: s.name, group: g, ...(s.since ? { since: s.since } : {}), ret: s.ret, params: s.params };
  });
  for (const name of group.keys()) if (!symbols.some((s) => s.name === name)) throw new Error(`${name}: in the plan but not in node_api.h`);
  const order = [...group.keys()];
  symbols.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
  return { napiVersion: 10, header: 'node_api.h (Node.js 26)', symbols };
}

export function validate(list) {
  const names = list.symbols.map((s) => s.name);
  if (new Set(names).size !== names.length) throw new Error('duplicate symbol');
  const napi = names.filter((n) => n.startsWith('napi_')).length;
  const nodeApi = names.filter((n) => n.startsWith('node_api_')).length;
  if (napi !== NAPI_COUNT || nodeApi !== NODE_API_COUNT || names.length !== napi + nodeApi) {
    throw new Error(`expected ${NAPI_COUNT} napi_* + ${NODE_API_COUNT} node_api_*, found ${napi} + ${nodeApi} of ${names.length}`);
  }
  for (const [g, count, members] of GROUPS) {
    const have = list.symbols.filter((s) => s.group === g).map((s) => s.name);
    if (have.length !== count || members.some((n) => !have.includes(n))) throw new Error(`group ${g}: expected ${count}, found ${have.length}`);
  }
}

const SCALARS = new Map([
  ['bool', 'bool'], ['_Bool', 'bool'], ['char', 'c_char'], ['size_t', 'usize'], ['int', 'c_int'], ['int32_t', 'i32'], ['uint32_t', 'u32'],
  ['int64_t', 'i64'], ['uint64_t', 'u64'], ['double', 'f64'], ['void', 'c_void'], ['char16_t', 'u16'],
  ['node_api_basic_env', 'napi_env'], ['node_api_nogc_env', 'napi_env'], ['node_api_basic_finalize', 'napi_finalize'],
  ['node_api_nogc_finalize', 'napi_finalize'], ['uv_loop_s', 'uv_loop_s'],
]);
const NAMED = /^(?:napi_[a-z_0-9]+)$/;

/** The Rust spelling of a C parameter / return type (`const` binds to the pointee, innermost first). */
export function rustType(c) {
  const m = /^(const )?([A-Za-z_]\w*)(?: const)?(\**)$/.exec(c);
  if (!m) throw new Error(`unsupported C type ${c}`);
  const base = SCALARS.get(m[2]) ?? (NAMED.test(m[2]) ? m[2] : null);
  if (!base) throw new Error(`unsupported C type ${c}`);
  const depth = m[3].length;
  if (depth === 0) return base === 'c_void' ? '()' : base;
  let out = `${m[1] ? '*const' : '*mut'} ${base}`;
  for (let i = 1; i < depth; i++) out = `*mut ${out}`;
  return out;
}

const HEADER = '// @generated by tools/codegen/napi-gen.mjs from node_api_v8.json; do not edit.\n';

export function render(list) {
  validate(list);
  const names = list.symbols.map((s) => s.name);
  const rs = [HEADER,
    '//! The Node-API v8 export table: the force-pull anchor and one signature assertion per symbol of the source list.',
    '#![allow(clippy::type_complexity)]',
    'use super::*;',
    '',
    `/// Number of exported Node-API symbols (${NAPI_COUNT} \`napi_*\` + ${NODE_API_COUNT} \`node_api_*\`).`,
    `pub const NAPI_SYMBOL_COUNT: usize = ${names.length};`,
    '/// Every exported symbol, in the order of the source list.',
    `pub static NAPI_SYMBOL_NAMES: [&str; ${names.length}] = [`,
    ...names.map((n) => `    "${n}",`),
    '];',
    '/// One code address of the table (an immutable function pointer).',
    '#[repr(transparent)]',
    'pub struct Anchor(pub *const ());',
    '// SAFETY: function addresses, never written.',
    'unsafe impl Sync for Anchor {}',
    '/// The force-pull anchor: a program that opens a `.node` addon references this table, so the archive members',
    '/// defining every symbol are linked and kept until the dynamic export list publishes them.',
    '#[no_mangle]',
    `pub static LITH_NAPI_SYM_ANCHOR: [Anchor; ${names.length}] = [`,
    ...names.map((n) => `    Anchor(${n} as *const ()),`),
    '];',
  ];
  for (const s of list.symbols) {
    const params = s.params.map((p) => rustType(p.type)).join(', ');
    const ret = rustType(s.ret);
    rs.push(`const _: unsafe extern "C" fn(${params})${ret === '()' ? '' : ` -> ${ret}`} = ${s.name};`);
  }
  const elf = `{\n${names.map((n) => `  ${n};`).join('\n')}\n};\n`;
  const macos = names.map((n) => `_${n}\n`).join('');
  const win = `EXPORTS\n${names.map((n) => `  ${n}\n`).join('')}`;
  return new Map([
    [join(DIR, 'symbols.rs'), rs.join('\n') + '\n'],
    [join(DIR, 'exports/napi.elf.list'), elf],
    [join(DIR, 'exports/napi.macos.sym'), macos],
    [join(DIR, 'exports/napi.win.def'), win],
  ]);
}

/** One symbol per line: the list reads (and diffs) like the header it came from. */
export function formatList(list) {
  const head = JSON.stringify({ napiVersion: list.napiVersion, header: list.header }).slice(0, -1);
  return `${head},"symbols":[\n${list.symbols.map((s) => JSON.stringify(s)).join(',\n')}\n]}\n`;
}

export function sourceList() {
  return JSON.parse(readFileSync(SOURCE, 'utf8'));
}

if (import.meta.main) {
  const args = options(process.argv.slice(2), ["derive"], ["check"]);
  if (args.derive !== undefined) {
    const include = args.derive;
    if (!include || !existsSync(join(include, 'node_api.h'))) throw new Error('--derive <dir containing node_api.h>');
    const list = derive(include);
    validate(list);
    writeFileSync(SOURCE, formatList(list));
    console.log(`napi-gen ${relative(ROOT, SOURCE)}: ${list.symbols.length} symbols`);
  }
  const check = args.check;
  let stale = 0;
  for (const [file, text] of render(sourceList())) {
    const same = existsSync(file) && readFileSync(file, 'utf8') === text;
    if (check) {
      if (!same) { console.error(`${relative(ROOT, file)} is stale. Run node tools/codegen/napi-gen.mjs`); stale++; }
      continue;
    }
    if (!same) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); }
    console.log(`napi-gen ${relative(ROOT, file)}${same ? ' (unchanged)' : ' (written)'}`);
  }
  if (stale) process.exit(1);
}
