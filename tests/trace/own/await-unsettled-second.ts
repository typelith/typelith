// The same at a later await, inside a statement, and with a promise that waits for another one.
for (let i = 0; i < 3; i++) {
  await Promise.resolve();
  console.log("turn", i);
  if (i === 1) await (async () => { await new Promise<void>(() => {}); })();
}
