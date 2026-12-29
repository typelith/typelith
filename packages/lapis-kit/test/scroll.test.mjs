import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { project } from './consumer.mjs';
import { buildProgram } from "../../compiler/test/support/build-program.mjs";

test('the scrollbar of a ScrollArea (native/scroll.tsx)', () => {
  const out = mkdtempSync(join(tmpdir(), 'lapis-kit-scroll-'));
  try {
    const exe = join(out, 'app');
    buildProgram(['--dev', '--jobs', '4',
      '--project', join(project, 'tsconfig.scroll.json'), '-o', exe], { cwd: project });
    const lines = execFileSync(exe, [], { cwd: out, encoding: 'utf8', timeout: 60000, env: { ...process.env, LITH_UI_WINDOW: '0', LITH_UI_RENDERER: 'reference' } }).trim().split('\n');
    assert.deepEqual(lines, [
      'fits: no scrollbar',
      'grew: 24 hidden 0',
      'said: scrollbar vertical 0 0 1800 of the area',
      'shrank: no scrollbar',
      'even, hovered: 1',
      'even, to the end: at the end back 0 from the pointer 0',
      'even, to the start: 0',
      'even, rendered again: 0 text pressed 0',
      'mixed, hovered: 1',
      'mixed, to the end: at the end back 0 from the pointer 0',
      'mixed, to the start: 0',
      'mixed, rendered again: 0 text pressed 0',
      'grows in a drag: back 0 lengths 1 thumb 95',
      'grows in a drag, to the end: at the end',
      'let go: a shorter thumb bottom 200',
      'a page down: 175',
      'another: 350',
      'a page up: 175',
      'a higher window: 80',
      'a lower one: 24',
      'a finger on the edge: scrolls the content thumb shows',
      '60 frames of scrolling: rendered 0 opacity 1 thumb moved',
      'a second later: 0',
      'with motion: fades in fades out',
      'with less motion: there at once gone at once',
      'thickness: 4 under the pointer 8 text 300',
      'shared: true 200 800 0 100 120',
      'nested: scrollbar true',
      'no travel: 20 0',
      'read only: 24 0',
    ]);
  } finally { rmSync(out, { recursive: true, force: true }); }
});
