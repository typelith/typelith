async function nullResources(): Promise<void> {
  Promise.resolve().then(() => console.log("first")).then(() => console.log("second"));
  {
    await using a = null;
    await using b = undefined;
    console.log("body");
  }
  console.log("after");
}
await nullResources();
export {};
