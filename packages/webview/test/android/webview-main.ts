import { createWebView } from "@lapisui/webview";
import { logLine } from "../../../bindgen-android/test-support/log.js";

createWebView({ url: "https://example.com/", surfaceId: "s" }).then(() => logLine("view created"), (e: unknown) => logLine("view " + ((e as { code?: string }).code ?? String(e))));
