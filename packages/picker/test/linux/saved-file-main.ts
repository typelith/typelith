// Built and run by ../saved-file.test.mjs: argv[2] is a directory of old files the test checks afterwards.
import { pickedFile } from "../../src/host/posix-files.js";
import { exportTo, savedFile } from "../../src/host/saved-file.js";
import { PlatformError } from "@lapisui/capability-types";
import * as process from "lith:process";

const dir = process.argv[2] ?? "";
const open = (name: string) => savedFile(`${dir}/${name}`, name);
const encoder = new TextEncoder();

async function main(): Promise<void> {
  await (await open("unwritten")).close();
  console.log("unwritten closed");

  const partial = await open("partial");
  const writer = partial.writable.getWriter();
  await writer.write(encoder.encode("never committed"));
  writer.releaseLock();
  await partial.close();
  console.log("partial closed");

  let pulls = 0;
  const failing = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (pulls++ === 0) controller.enqueue(encoder.encode("half"));
      else controller.error(new Error("source failed"));
    },
  });
  try {
    await failing.pipeTo((await open("midway")).writable);
  } catch (error) {
    console.log("midway", error instanceof Error ? error.message : "other");
  }

  // the system refuses to rename a file over a directory
  try {
    await exportTo(await open("directory"), new Blob(["new"]));
  } catch (error) {
    console.log("directory", error instanceof Error ? "refused" : "other");
  }

  console.log("written", await exportTo(await open("written"), new Blob(["new contents"])));

  for (const name of ["script", "link", "new-link", "protected"]) {
    try {
      console.log(name, await exportTo(await open(name), new Blob([`saved through ${name}`])));
    } catch (error) {
      console.log(name, code(error));
    }
  }

  // a lease closed first: closing the writable afterwards must not look like a save
  const late = await open("late");
  const lateWriter = late.writable.getWriter();
  await lateWriter.write(encoder.encode("too late"));
  await late.close();
  try { await lateWriter.close(); console.log("late no error"); } catch (error) { console.log("late", code(error)); }

  // open, change, save, twice
  const file = await pickedFile(`${dir}/edited`);
  for (const text of ["first edit", "second"]) {
    await new Blob([text]).stream().pipeTo(await file.createWritable());
    console.log("edited", file.size, await new Response(await file.openStream()).text(), (await file.readBytes(text.length)).length);
  }
  const given = (await file.createWritable()).getWriter();
  await given.write(encoder.encode("half"));
  await given.abort();
  const unfinished = (await file.createWritable()).getWriter();
  await unfinished.write(encoder.encode("half"));
  await file.close();
  try { await unfinished.close(); console.log("unfinished no error"); } catch (error) { console.log("unfinished", code(error)); }
  try { await file.createWritable(); console.log("closed no error"); } catch (error) { console.log("closed", error instanceof Error ? error.name : "other"); }
  const readOnly = await pickedFile(`${dir}/edited`, false);
  try { await readOnly.createWritable(); console.log("read-only no error"); } catch (error) { console.log("read-only", code(error)); }
}

const code = (error: unknown): string => error instanceof PlatformError ? error.code : String(error);

await main();
