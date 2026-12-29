// Async closures nested in async functions, capturing outer locals and loop variables.
async function outer(): Promise<string> {
  const parts: string[] = [];
  let prefix = "p";
  const inner = async (n: number): Promise<void> => {
    for (let i = 0; i < n; i++) {
      await null;
      parts.push(`${prefix}${n}${i}`);
    }
  };
  const tasks: Promise<void>[] = [];
  for (let k = 1; k <= 2; k++) {
    tasks.push(inner(k));
    await null;
    prefix = prefix + "q";
  }
  await Promise.all(tasks);
  const deep = async (): Promise<string> => {
    const deeper = async (): Promise<string> => {
      await null;
      return `deep ${prefix}`;
    };
    return (await deeper()).toUpperCase();
  };
  parts.push(await deep());
  return parts.join(" ");
}
outer().then((s) => console.log(s));
