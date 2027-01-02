// Exercises NSNotificationCenter observation (locale + launch notifications) and Objective-C locale
// decoding (NSDateFormatter template "j" for hour24 and NSLocaleMeasurementSystem for measurementSystem).
import { observeNotifications } from "@lapisui/capability-types/objc";
import { objc } from "lith:ffi";
import * as App from "../../src/gen/macos.gen.js";
import { takeLaunches } from "../../src/host/macos-launches.js";
import { localeOf } from "../../src/host/macos-locale.js";

function check(ok: boolean, what: string): void {
  if (!ok) throw new Error(what);
}

// 1. In-process notifications exercise both observers' lifetimes without changing system preferences.
const NSNotificationCenter = objc.find("NSNotificationCenter");
const addObserver = NSNotificationCenter.method("addObserverForName:object:queue:usingBlock:", {
  arguments: ["NSString?", "id?", "NSOperationQueue?", { block: ["NSNotification"], return: "void" }],
  return: "id",
});
const removeObserver = NSNotificationCenter.method("removeObserver:", { arguments: ["id"], return: "void" });
const noteObject = objc.find("NSNotification").property("object", "id?");
const addObject = objc.find("NSMutableArray").method("addObject:", { arguments: ["id"], return: "void" });

using center = App.NSNotificationCenter.defaultCenter;
const batch = ["example:hello", "file:///a%20b"];
let changes = 0;
let launches = 0;

using takeBlock = objc.block({ block: ["NSNotification"], return: "void" }, note => {
  using n = note;
  using obj = noteObject.get(n);
  if (obj !== null) {
    using arr = obj.as("NSMutableArray");
    using items = objc.box("NSArray<NSString>", batch);
    addObject(arr, items);
  }
});
const takeToken = addObserver(center, "LapisTakeLaunches", null, null, takeBlock);
const localeNote = objc.constant("NSCurrentLocaleDidChangeNotification", "NSString");
const tzNote = objc.constant("NSSystemTimeZoneDidChangeNotification", "NSString");

function notify(): void {
  center.postNotificationNameObject(localeNote, null);
  center.postNotificationNameObject(tzNote, null);
  center.postNotificationNameObject("LapisLaunchAvailable", null);
}

try {
  const locale = observeNotifications([localeNote, tzNote], () => { changes++; });
  const launch = observeNotifications("LapisLaunchAvailable", () => { launches++; });
  notify();
  check(changes === 2 && launches === 1, `expected 2/1, got ${changes}/${launches}`);
  const batches = takeLaunches();
  check(JSON.stringify(batches) === JSON.stringify([batch]), `unexpected batches: ${JSON.stringify(batches)}`);
  locale.close();
  launch.close();
  notify();
  check(changes === 2 && launches === 1, `after close expected 2/1, got ${changes}/${launches}`);
} finally {
  removeObserver(center, takeToken);
  takeToken.close();
}

// 2. Prove hour24 (template "j") and measurementSystem (NSLocaleMeasurementSystem) across representative locales.
const cases: readonly [string, string, boolean, "us" | "uk" | "metric"][] = [
  ["en_US", "en-US", false, "us"],
  ["en_GB", "en-GB", true, "uk"],
  ["de_DE", "de-DE", true, "metric"],
  ["ja_JP", "ja-JP", true, "metric"],
  ["zh_Hans_CN", "zh-CN", true, "metric"],
  ["sr_Latn_RS", "sr-Latn-RS", true, "metric"],
  ["en_US@hours=h23", "en-US", true, "us"],
  ["de_DE@hours=h12", "de-DE", false, "metric"],
  ["en_US@measure=metric", "en-US", false, "metric"],
  ["en_US@rg=gbzzzz", "en-US", true, "uk"],
];
for (const [id, language, hour24, measurement] of cases) {
  using loc = App.NSLocale.localeWithLocaleIdentifier(id);
  const got = localeOf(loc, "UTC");
  check(got.language === language, `${id}: language ${got.language} !== ${language}`);
  check(got.hour24 === hour24, `${id}: hour24 ${got.hour24} !== ${hour24}`);
  check(got.measurementSystem === measurement, `${id}: measurement ${got.measurementSystem} !== ${measurement}`);
}
console.log("observers and locales ok");
