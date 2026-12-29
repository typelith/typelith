import { stdout } from "lith:process";

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

/** `write` and `console.log` in turn, whole lines and parts of them: the reader sees them in the order of the calls. */
export async function stdoutOrder(): Promise<void> {
  const writer = stdout().getWriter();
  // A stream starts first: until then a write that is not awaited comes after a console.log behind it (Web Streams).
  await writer.write(bytes("start\n"));
  for (let i = 0; i < 200; i++) {
    void writer.write(bytes("w" + String(i) + ";"));
    console.log("l" + String(i));
    await writer.write(bytes("x" + String(i) + "\n"));
  }
  // More than a pipe holds, and a line right behind it that nothing waited for.
  void writer.write(bytes("y".repeat(300000)));
  console.log("|last");
}
