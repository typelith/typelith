async function main(): Promise<void> {
  console.log("waiting");
  await new Promise<void>(() => {});
  console.log("settled");
}
main();
