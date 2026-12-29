async function main(): Promise<void> {
  await new Promise<void>((resolve: () => void): void => { setTimeout(resolve, 10); });
  throw new Error("after an await");
}
setInterval(() => {}, 1000);
void main();
