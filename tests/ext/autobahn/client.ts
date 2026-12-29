// The client wstest's fuzzingserver drives: ask for the number of cases, run each one echoing, then ask for the report.
import * as process from "lith:process";

const sabotage = process.argv[2] === "sabotage";

function open(path: string, echo: boolean): Promise<string> {
  return new Promise<string>(done => {
    const ws = new WebSocket("ws://127.0.0.1:9001/" + path);
    ws.binaryType = "arraybuffer";
    let last = "";
    ws.onmessage = event => {
      const data = event.data as string | ArrayBuffer;
      if (!echo) last = data as string;
      else try {
      if (!sabotage) ws.send(data);
      else if (typeof data === "string") ws.send(data + "x");
      else ws.send(new Uint8Array(data.byteLength + 1));
      } catch (error) {
        console.log("send threw: " + (error instanceof Error ? error.name + ": " + error.message : String(error)));
      }
    };
    ws.onerror = () => {};
    ws.onclose = () => done(last);
  });
}

async function main(): Promise<void> {
  const count = Number(await open("getCaseCount", false));
  for (let i = 1; i <= count; i++) await open("runCase?case=" + i + "&agent=lith", true);
  await open("updateReports?agent=lith", false);
  console.log("ran " + count);
}
main();
