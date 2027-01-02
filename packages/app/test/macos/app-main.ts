import { autostart, dirs, info, launches, locale, openSettings, openUrl, PlatformError, revealFile, setBadge, watchLocale } from "@lapisui/app";
import { requestReview } from "@lapisui/app/review";
import { begin } from "../../../background/src/completion.js";
import { argv } from "lith:process";

async function code(work: () => Promise<unknown>): Promise<string> {
  try { return String(await work()); }
  catch (error) {
    if (error instanceof PlatformError) return error.code;
    throw error;
  }
}

async function main(): Promise<void> {
  const app = await info();
  console.log("info", String(app.id), app.packaging);
  if (argv[2] === "info") {
    console.log("review", await code(requestReview));
    return;
  }
  console.log(JSON.stringify(await dirs()));
  console.log("reused", JSON.stringify(await dirs()));
  console.log("url", await code(() => openUrl("file:///")));
  console.log("settings", await code(openSettings));
  console.log("review", await code(requestReview));
  console.log("login", await code(() => autostart.get()), await code(() => autostart.set(true)), await code(() => autostart.set(false)));
  console.log("args", await code(() => autostart.set(true, { args: [] })), await code(() => autostart.set(false, { args: ["x"] })));
  console.log("badge", await code(() => setBadge(-1)), await code(() => setBadge(0.5)));
  console.log("missing", await code(() => revealFile("missing-file-in-private-dir")));
  console.log("source", await code(() => revealFile({ name: "text", mimeType: "text/plain", size: 0, replay: "reopen",
    openStream: async () => new ReadableStream<Uint8Array>() })));
  const current = await locale();
  console.log("locale", current.language.length > 0, current.timeZone.length > 0, typeof current.hour24, current.measurementSystem !== null);
  const controller = new AbortController();
  const feed = watchLocale({ signal: controller.signal });
  const reading = feed[Symbol.asyncIterator]().next();
  controller.abort();
  await feed.close();
  await feed.close();
  const cancelled = watchLocale({ signal: controller.signal });
  console.log("aborted", (await reading).done, (await cancelled[Symbol.asyncIterator]().next()).done);
  await cancelled.close();
  const stop = new AbortController();
  const incoming = launches({ signal: stop.signal });
  const duplicate = launches();
  const dupCode = await code(() => duplicate[Symbol.asyncIterator]().next());
  const next = incoming[Symbol.asyncIterator]().next();
  stop.abort();
  console.log("feeds", (await next).done, (await launches({ signal: stop.signal })[Symbol.asyncIterator]().next()).done, dupCode);
  await incoming.close();
  await incoming.close();
  const lease = await begin("saving");
  await lease.close();
  await lease.close();
}

await main();
