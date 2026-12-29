// Built for Windows by ../windows.test.mjs and run in the VM's console session:
// tests canShare, prepare, share (real IDataTransferManagerInterop::GetForWindow + ShowShareUIForWindow),
// and typed UNSUPPORTED_OPTION errors on empty payloads or unsupported file streams.
import { canShare, prepare, share, PlatformError } from "@lapisui/share";

console.log("can-empty " + String(canShare({})));
console.log("can-text " + String(canShare({ title: "Lith", text: "Hello Share" })));
console.log("can-url " + String(canShare({ title: "Lith", url: "https://example.com" })));
const prep = await prepare({ title: "Lith Share Test", text: "Hello from the test", url: "https://example.com" });
const res = await share(prep);
await prep.close();
console.log("result " + JSON.stringify(res));
// More than a process has slots for one kind of native callback (16).
let repeated = 0;
for (; repeated < 20; repeated++) await share({ title: "Lith", text: "again " + String(repeated) });
console.log("repeated " + String(repeated));
try {
  await share({});
} catch (e) {
  console.log("empty-err " + (e instanceof PlatformError ? e.code : String(e)));
}
