import { scan, PlatformError } from "@lapisui/bluetooth";
try {
  const feed = await scan({ timeoutMs: 3000 });
  console.log("started");
  await feed.close();
} catch (error) {
  if (!(error instanceof PlatformError)) throw error;
  console.log(error.code);
}
