import test from 'node:test';
import { runArchive } from './archive-run.mjs';
test('anchored overlays on the native host: side changes, arrows, rectangle targets', () => runArchive('native-anchor.ts', 'native anchor passed'));
