// try / catch / finally spanning awaits: rejections become exceptions, finally always runs.
function fail(msg: string): Promise<number> {
  return new Promise((_, reject) => setTimeout(() => reject(new Error(msg)), 1));
}
async function one(): Promise<string> {
  try {
    await fail("boom");
    return "unreachable";
  } catch (e) {
    return "caught " + (e as Error).message;
  }
}
async function nested(): Promise<void> {
  try {
    try {
      await fail("inner");
    } catch (e) {
      console.log("inner catch", (e as Error).message);
      await Promise.resolve();
      throw new Error("rethrown");
    } finally {
      console.log("inner finally");
      await null;
      console.log("inner finally after await");
    }
  } catch (e) {
    console.log("outer catch", (e as Error).message);
  } finally {
    console.log("outer finally");
  }
}
async function syncThrowInsideTry(): Promise<number> {
  let x = 0;
  try {
    x = await Promise.resolve(1);
    JSON.parse("{bad json");
    x = 2;
  } catch (e) {
    console.log("sync throw caught after await:", e instanceof SyntaxError);
    x += 10;
  }
  return x;
}
async function catchWithoutBinding(): Promise<string> {
  try {
    await fail("x");
  } catch {
    return "no binding";
  }
  return "?";
}
async function main(): Promise<void> {
  console.log(await one());
  await nested();
  console.log(await syncThrowInsideTry());
  console.log(await catchWithoutBinding());
  try {
    await nested2();
  } catch (e) {
    console.log("main caught", (e as Error).message);
  }
}
async function nested2(): Promise<void> {
  try {
    await Promise.resolve();
  } finally {
    console.log("finally before propagation");
  }
  throw new Error("after finally");
}
main();
