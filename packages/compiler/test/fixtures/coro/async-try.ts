// try / catch / finally across await; an uncaught exception rejects the Promise (also one thrown synchronously)
async function fail(msg: string): Promise<number> {
  await 0;
  throw msg;
}

async function t1(): Promise<string> {
  let state = "init";
  try {
    state = "trying";
    await fail("boom");
    state = "unreachable";
    return "no";
  } catch (e) {
    console.log("caught", e, state);
  } finally {
    console.log("finally 1");
    await 1;
    console.log("finally 1 after await");
  }
  try {
    return "ret";
  } finally {
    await 2;
    console.log("finally 2");
  }
}

async function t2(): Promise<void> {
  await 0;
  throw "t2 error";
}

async function t3(): Promise<number> {
  throw "sync throw";
}

async function t4(): Promise<number> {
  for (let i = 0; i < 3; i++) {
    try {
      if (i === 1) throw "in loop";
      await i;
      console.log("t4 ok", i);
    } catch (e) {
      console.log("t4 caught", e, i);
      continue;
    } finally {
      console.log("t4 finally", i);
    }
  }
  return 4;
}

t1().then((v) => console.log("t1", v));
t2().then(() => console.log("no"), (e) => console.log("t2 rejected", e));
t3().then(undefined, (e) => console.log("t3 rejected", e));
t4().then((v) => console.log("t4", v));
console.log("sync end");
