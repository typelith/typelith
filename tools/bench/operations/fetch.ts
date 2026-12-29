// This benchmark consumes every response to make its connection reusable.
import { env } from "lith:process";

async function main(): Promise<void> {
  const url = env["LITH_FETCH_BENCH_URL"]!;
  for (let i = 0; i < 50; i++) {
    const response = await fetch(url);
    if (response.status !== 200 || await response.text() !== String(i)) throw new Error("wrong response");
  }
  console.log("complete");
}
main();
