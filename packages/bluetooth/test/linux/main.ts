import { scan, PlatformError } from "@lapisui/bluetooth";
try {
  await using feed = scan({ timeoutMs: 1000 });
  for await (const _ of feed) break;
  console.log("started");
} catch (error) {
  if (!(error instanceof PlatformError)) throw error;
  console.log(error.code);
}
