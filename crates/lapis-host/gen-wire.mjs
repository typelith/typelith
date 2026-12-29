// Single-source generator for native/lith_wire.gen.h (C/Objective-C wire & input constants).
// Usage:
//   node crates/lapis-host/gen-wire.mjs           # write native/lith_wire.gen.h
//   node crates/lapis-host/gen-wire.mjs --check   # verify native/lith_wire.gen.h is up to date
//   node crates/lapis-host/gen-wire.mjs --stdout  # print generated header to stdout
import { readFileSync, writeFileSync } from 'node:fs';

export const WIRE_SECTIONS = [
  {
    comment: 'Platform input event kinds (lapis_host::IN_*, lapis_host::input::IN_GESTURE, app.ts)',
    entries: [
      ['IN_MOVE', '16'],
      ['IN_DOWN', '17'],
      ['IN_UP', '18'],
      ['IN_WHEEL', '19'],
      ['IN_KEYDOWN', '20'],
      ['IN_KEYUP', '21'],
      ['IN_CANCEL', '23'],
      ['IN_BARRIER', '29'],
      ['IN_GESTURE', '30'],
      ['IN_CLOSE', '31'],
    ],
  },
  {
    comment: 'Barrier query IDs (IN_BARRIER id parameter, app.ts)',
    entries: [
      ['LITH_BARRIER_DEFAULT', '0'],
      ['LITH_BARRIER_CONTEXT_MENU', '1'],
    ],
  },
  {
    comment: 'Key modifier flags (lapis_host::keys, input.ts)',
    entries: [
      ['LITH_MOD_SHIFT', '1'],
      ['LITH_MOD_CTRL', '2'],
      ['LITH_MOD_ALT', '4'],
      ['LITH_MOD_META', '8'],
    ],
  },
  {
    comment: 'High-bit key dispatch flags in seq (lapis_host::edit_route / keys, input.ts)',
    entries: [
      ['KEY_PLATFORM', '0x100'],
      ['KEY_ASK', '0x200'],
      ['KEY_COMPOSING', '0x400'],
      ['KEY_DEFAULT_ONLY', '0x800'],
      ['KEY_LET_GO', '0x1000'],
    ],
  },
  {
    comment: 'Key attribute flags for lith_edit_route (lapis_host::text_edit)',
    entries: [
      ['KF_PRINTABLE', '1'],
      ['KF_SHIFT', '2'],
      ['KF_NON_TEXT', '4'],
      ['KF_WORD', '8'],
      ['KF_SHORTCUT', '16'],
      ['KF_FN', '32'],
      ['KF_IME', '64'],
      ['KF_QUEUED', '128'],
    ],
  },
  {
    comment: 'Key route outcomes and lith_edit_end_key results (lapis_host::text_edit, lapis_edit::surface)',
    entries: [
      ['ROUTE_TS', '0'],
      ['ROUTE_IME', '1'],
      ['ROUTE_ASK_TS', '2'],
      ['ROUTE_COMMAND', '16'],
      ['ROUTE_COMMAND_COUNT', '6'],
      ['LITH_END_KEY_NONE', '0'],
      ['LITH_END_KEY_HANDLED', '1'],
      ['LITH_END_KEY_UNHANDLED', '2'],
    ],
  },
  {
    comment: 'Edit menu state flags (lapis_edit::surface::MENU_*)',
    entries: [
      ['MENU_CUT', '1'],
      ['MENU_COPY', '2'],
      ['MENU_PASTE', '4'],
      ['MENU_SELECT_ALL', '8'],
      ['MENU_FIELD', '16'],
      ['MENU_UNDO', '32'],
      ['MENU_REDO', '64'],
    ],
  },
  {
    comment: 'IME marked-text clause styles (lapis_host::edit_ffi, lapis_edit::core::ClauseStyle)',
    entries: [
      ['LITH_CLAUSE_RAW', '0'],
      ['LITH_CLAUSE_TARGET_CONVERTED', '1'],
      ['LITH_CLAUSE_CONVERTED', '2'],
    ],
  },
  {
    comment: 'DOM mouse button indices (lapis_host::input::MouseButtons, app.ts)',
    entries: [
      ['LITH_BTN_PRIMARY', '0'],
      ['LITH_BTN_AUXILIARY', '1'],
      ['LITH_BTN_SECONDARY', '2'],
      ['LITH_BTN_BACK', '3'],
      ['LITH_BTN_FORWARD', '4'],
      ['LITH_BTN_COUNT', '5'],
    ],
  },
  {
    comment: 'Wheel stream phases (lapis::wire::WheelPhase, lapis::compositor::input)',
    entries: [
      ['LITH_WHEEL_DISCRETE', '0'],
      ['LITH_WHEEL_BEGIN', '1'],
      ['LITH_WHEEL_UPDATE', '2'],
      ['LITH_WHEEL_END', '3'],
      ['LITH_WHEEL_MOMENTUM', '4'],
      ['LITH_WHEEL_MOMENTUM_END', '5'],
      ['LITH_WHEEL_CANCEL', '6'],
    ],
  },
  {
    comment: 'Surface chrome flags and window open error codes (lapis_host::apple_window)',
    entries: [
      ['LITH_CHROME_RESIZABLE', '1'],
      ['LITH_CHROME_TRANSPARENT_TITLEBAR', '2'],
      ['LITH_OPEN_ERR_NOT_MAIN_THREAD', '1'],
      ['LITH_OPEN_ERR_NO_METAL', '2'],
      ['LITH_OPEN_ERR_NO_DISPLAY', '3'],
      ['LITH_OPEN_ERR_WINDOW_ALLOC', '4'],
      ['LITH_OPEN_ERR_NO_METAL_LAYER', '5'],
      ['LITH_OPEN_ERR_EMPTY_SIZE', '6'],
      ['LITH_MAX_DRAWABLE_DIM', '16384'],
    ],
  },
  {
    comment: 'OS-tester native ingress event tags (lapis_host::os_tester::INGRESS_*)',
    entries: [
      ['LITH_INGRESS_MOUSE_DOWN', '1'],
      ['LITH_INGRESS_MOUSE_UP', '2'],
      ['LITH_INGRESS_MOUSE_MOVE', '3'],
      ['LITH_INGRESS_WHEEL_DISCRETE', '4'],
      ['LITH_INGRESS_WHEEL_TRACKPAD', '5'],
      ['LITH_INGRESS_MAGNIFY', '6'],
      ['LITH_INGRESS_KEY', '7'],
    ],
  },
  {
    comment: 'CSS cursor indices (crates/lapis/style-fields.json cursors)',
    entries: [
      ['LITH_CURSOR_AUTO', '0'],
      ['LITH_CURSOR_DEFAULT', '1'],
      ['LITH_CURSOR_POINTER', '2'],
      ['LITH_CURSOR_TEXT', '3'],
      ['LITH_CURSOR_MOVE', '4'],
      ['LITH_CURSOR_WAIT', '5'],
      ['LITH_CURSOR_HELP', '6'],
      ['LITH_CURSOR_NOT_ALLOWED', '7'],
      ['LITH_CURSOR_GRAB', '8'],
      ['LITH_CURSOR_GRABBING', '9'],
      ['LITH_CURSOR_CROSSHAIR', '10'],
      ['LITH_CURSOR_PROGRESS', '11'],
      ['LITH_CURSOR_NONE', '12'],
      ['LITH_CURSOR_CONTEXT_MENU', '13'],
      ['LITH_CURSOR_CELL', '14'],
      ['LITH_CURSOR_COPY', '15'],
      ['LITH_CURSOR_ALIAS', '16'],
      ['LITH_CURSOR_NO_DROP', '17'],
      ['LITH_CURSOR_ALL_SCROLL', '18'],
      ['LITH_CURSOR_COL_RESIZE', '19'],
      ['LITH_CURSOR_ROW_RESIZE', '20'],
      ['LITH_CURSOR_ZOOM_IN', '21'],
      ['LITH_CURSOR_ZOOM_OUT', '22'],
    ],
  },
];

export function renderWireHeader() {
  const blocks = WIRE_SECTIONS.map(({ comment, entries }) => {
    const body = entries.map(([name, value]) => `  ${name} = ${value},`).join('\n');
    return `// ${comment}\nenum {\n${body}\n};`;
  });
  return [
    '// Generated by crates/lapis-host/gen-wire.mjs — DO NOT EDIT BY HAND.',
    '#pragma once',
    '',
    ...blocks,
    '',
  ].join('\n');
}

if (import.meta.main) {
  const output = renderWireHeader();
  if (process.argv.includes('--stdout')) {
    process.stdout.write(output);
  } else {
    const url = new URL('./native/lith_wire.gen.h', import.meta.url);
    if (process.argv.includes('--check')) {
      if (readFileSync(url, 'utf8') !== output) {
        throw new Error('stale native/lith_wire.gen.h (run `node crates/lapis-host/gen-wire.mjs`)');
      }
    } else {
      writeFileSync(url, output);
    }
  }
}
