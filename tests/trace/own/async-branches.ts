// await in if / else, switch (with fallthrough), ?:, &&, || and ??.
async function v<T>(x: T): Promise<T> {
  return x;
}
async function classify(n: number): Promise<string> {
  if (n < 0) {
    return "neg " + (await v(-n));
  } else if (n === 0) {
    return "zero";
  } else {
    const half = await v(n / 2);
    if (half > 2) return "big";
  }
  return "small";
}
async function sw(x: string): Promise<string> {
  let out = "";
  switch (await v(x)) {
    case "a":
      out += await v("A");
    // falls through
    case "b":
      out += "B";
      break;
    case "c": {
      const t = await v("C");
      out += t;
      return out + "!";
    }
    default:
      out += await v("?");
  }
  return out;
}
async function main(): Promise<void> {
  for (const n of [-3, 0, 2, 10]) console.log(n, await classify(n));
  for (const s of ["a", "b", "c", "d"]) console.log(s, await sw(s));
  const flag = await v(true);
  console.log(flag ? await v("yes") : "no");
  console.log(!flag ? "no" : await v("yes2"));
  let calls = 0;
  const f = (r: boolean): Promise<boolean> => {
    calls++;
    return v(r);
  };
  console.log(false && (await f(true)), calls);
  console.log(true && (await f(false)), calls);
  console.log(true || (await f(false)), calls);
  console.log(false || (await f(true)), calls);
  const maybe: string | undefined = undefined;
  console.log(maybe ?? (await v("fallback")));
  const present: string | undefined = "present";
  console.log(present ?? (await v("unused")));
}
main();
