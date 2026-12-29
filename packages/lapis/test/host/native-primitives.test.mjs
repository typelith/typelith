import test from 'node:test';
import { runArchive } from './archive-run.mjs';
test('The components and the native carousel and mask entries compile with lith', () => runArchive('native-primitives.ts', 'native primitives passed'));
