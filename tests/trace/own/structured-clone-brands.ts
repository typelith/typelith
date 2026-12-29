// Genuine platform objects must fail even when reached through a collection.
const target = { x: 1 };
for (const value of [new URL("https://example.org/"), new Headers(), new ReadableStream(),
  new WeakSet<object>(), new WeakRef(target), new FinalizationRegistry<number>(() => {})] as unknown[]) {
  try {
    structuredClone(new Set([value]));
    console.log("unexpected clone");
  } catch (err) {
    console.log((err as Error).name);
  }
}
