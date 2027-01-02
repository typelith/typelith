// Built by ../linux.test.mjs with `lith build` and run in a private desktop session (xdg-desktop-portal + gtk backend, the
// URL handler logging what it is launched with; no file manager, no notification server) with
// `myapp://open?x=1 <existing file>` as arguments. `off` as the first argument only removes the autostart entry.
import { PlatformError, autostart, dirs, info, launches, locale, openSettings, openUrl, revealFile, setBadge, singleInstance, watchLocale } from "@lapisui/app";
import { alert, confirm } from "@lapisui/app/dialog";
import { requestReview } from "@lapisui/app/review";
import { argv } from "lith:process";

async function code(work: () => Promise<unknown>): Promise<string> {
  try {
    return String(await work());
  } catch (e) {
    return e instanceof PlatformError ? e.code : String(e);
  }
}

async function main(): Promise<void> {
  if (argv[2] === "off") {
    await autostart.set(false);
    console.log("autostart off", await autostart.get());
    return;
  }
  const i = await info();
  console.log("info", String(i.id), i.packaging);
  const d = await dirs();
  console.log("dirs", `${d.data} ${d.cache} ${d.temp}`);
  console.log("openUrl", await code(() => openUrl("https://example.org/open?a=1&b=2")));
  console.log("openUrl file", await code(() => openUrl("file:///etc/hostname")));
  for (const url of [" \tFiLe:///etc/hostname", "content://x/1", "\u0001JavaScript:1", "in\ntent://x", "not a url"]) {
    console.log("openUrl", JSON.stringify(url), await code(() => openUrl(url)));
  }
  console.log("openSettings", await code(openSettings));
  const l = await locale();
  console.log("locale", l.language, l.timeZone, String(l.hour24), String(l.measurementSystem));
  const feed = watchLocale();
  const pending = feed[Symbol.asyncIterator]().next();
  await feed.close();
  const first = await pending;
  console.log("watch", first.done === true);
  console.log("autostart before", await autostart.get());
  await autostart.set(true, { args: ["--background", "two words"] });
  console.log("autostart on", await autostart.get());
  console.log("autostart now", await autostart.get());
  const incoming = launches();
  const got = await incoming[Symbol.asyncIterator]().next();
  if (got.done !== true) {
    const f = got.value.files[0]!;
    const text = await new Response(await f.openStream()).text();
    console.log("launch", got.value.urls[0], got.value.files.length, f.name, String(f.size), JSON.stringify(text));
    await f.close();
  }
  await incoming.close();
  console.log("reveal", await code(() => revealFile("/etc/hostname")));
  console.log("badge", await code(() => setBadge(3)));
  const lease = await singleInstance();
  console.log("single", lease !== null);
  if (lease !== null) await lease.close();
  console.log("review", await code(() => requestReview()));
  console.log("alert", await code(() => alert("x")), await code(() => confirm("y")));
}

await main();
