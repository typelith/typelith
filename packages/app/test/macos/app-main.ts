import { autostartStatus, deepLinks, dirs, info, openItems, openSettings, openUrl, PlatformError, revealFile, setAutostart, setBadge } from "@lapisui/app";
import { requestReview } from "@lapisui/app/review";
import { beginCompletion } from "@lapisui/app/completion";
import { locale, watchLocale } from "@lapisui/app/locale";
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
  console.log("login", await autostartStatus(), await setAutostart(true), await setAutostart(false));
  console.log("args", await code(() => setAutostart(true, { args: [] })), await code(() => setAutostart(false, { args: ["x"] })));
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
  console.log("consumers", await code(async () => deepLinks({ consumer: "" })), await code(async () => openItems({ consumer: "" })));
  const stop = new AbortController();
  const opts = { consumer: "test", signal: stop.signal };
  const links = deepLinks(opts);
  const files = openItems(opts);
  const next = links[Symbol.asyncIterator]().next();
  stop.abort();
  console.log("feeds", (await next).done, (await files[Symbol.asyncIterator]().next()).done,
    (await deepLinks(opts)[Symbol.asyncIterator]().next()).done, (await openItems(opts)[Symbol.asyncIterator]().next()).done);
  await links.close();
  await links.close();
  await files.close();
  await files.close();
  const lease = await beginCompletion("saving");
  await lease.close();
  await lease.close();
}

await main();
