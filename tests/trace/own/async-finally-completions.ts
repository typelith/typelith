// finally blocks with awaits on return / throw / break / continue paths.
async function retThroughFinally(): Promise<string> {
  try {
    await null;
    return "from try";
  } finally {
    console.log("finally runs before the return completes");
    await null;
  }
}
async function finallyOverrides(): Promise<string> {
  try {
    return "try value";
  } finally {
    await null;
    // eslint-disable-next-line no-unsafe-finally
    return "finally value";
  }
}
async function loopWithFinally(): Promise<string> {
  const out: string[] = [];
  for (let i = 0; i < 5; i++) {
    try {
      if (i === 1) continue;
      if (i === 3) break;
      out.push(`body${i}`);
      await null;
    } finally {
      out.push(`fin${i}`);
      await Promise.resolve();
    }
  }
  return out.join(" ");
}
async function nestedFinally(): Promise<string> {
  const out: string[] = [];
  outer: for (const a of [1, 2]) {
    try {
      try {
        await null;
        if (a === 2) break outer;
        out.push(`a${a}`);
      } finally {
        out.push(`inner${a}`);
      }
    } finally {
      await null;
      out.push(`outer${a}`);
    }
  }
  return out.join(" ");
}
async function throwThroughFinally(): Promise<void> {
  try {
    await null;
    throw new Error("thrown in try");
  } finally {
    console.log("finally sees the throw");
  }
}
async function returnInsideSyncTryFinally(): Promise<number> {
  await null;
  try {
    return 1;
  } finally {
    console.log("sync finally after await");
  }
}
async function main(): Promise<void> {
  console.log(await retThroughFinally());
  console.log(await finallyOverrides());
  console.log(await loopWithFinally());
  console.log(await nestedFinally());
  await throwThroughFinally().catch((e: unknown) => console.log("rejected:", (e as Error).message));
  console.log(await returnInsideSyncTryFinally());
}
main();
