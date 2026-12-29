import { nativeSuite } from './native-suite.mjs';

nativeSuite('native-events.ts', [
  'Rust layout receives reactive properties and DOM-shaped refs/events from the shared UI',
  'native Image automatically registers the existing Rust loader and emits load/error',
  'native ImageLoader cancels, shares, retries and decodes cached bytes',
  'native Image keeps thumbnail size until replacement and clears on failure',
  'native Image keeps its light variant while the dark request waits for a worker',
  'native RecycleList drops the old image even when reuse shares a batch',
  'native Image releases its own full quota only when decoded replacement waits',
  'a listener that removes itself during dispatch does not make the next one skip',
  'the buttons bit of every pointer button is the W3C one, never 0',
]);
