// The list of URL schemes openUrl refuses (src/host/open-url.ts), which every host uses. That the hosts do: web.test.mjs, linux.test.mjs,
// windows.test.mjs and android.test.mjs hand the same kinds of URL to openUrl itself.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkUrl } from "../src/host/open-url.ts";

const refused = { code: "UNSUPPORTED_OPTION" };

test("URLs other applications handle are opened, the application's own schemes included", () => {
  for (const url of ["http://example.org/", "https://example.org/a?b=1#c", "mailto:a@example.org", "tel:+15551234", "sms:+15551234", "geo:52.5,13.4",
    "market://details?id=org.example", "spotify:track:1", "vscode://file/home/me/a.ts", "obsidian://open?vault=x", "ssh://host/", "intents:x", "files:x"]) {
    assert.equal(checkUrl(url), new URL(url).href, url);
  }
  assert.equal(checkUrl("https://example.com/a b"), "https://example.com/a%20b");
});

test("local files, code in the URL and URLs that name a component are refused", () => {
  for (const url of ["file:///etc/passwd", "content://com.example.provider/1", "filesystem:https://example.org/temporary/x", "javascript:alert(1)",
    "vbscript:msgbox(1)", "data:text/html,<script>1</script>", "blob:https://example.org/1", "about:blank", "view-source:https://example.org/",
    "intent://scan/#Intent;scheme=zxing;end", "android-app://com.example/", "shell:startup", "ms-msdt:/id", "search-ms:query=x", "search:query=x",
    "ms-officecmd:{}", "C:\\Windows\\notepad.exe", "c:/x", "z:"]) {
    assert.throws(() => checkUrl(url), refused, url);
  }
});

test("letter case, leading blanks and control characters do not get a refused scheme through", () => {
  for (const scheme of ["file", "content", "javascript", "intent"]) {
    const mixed = [...scheme].map((c, i) => i % 2 === 0 ? c.toUpperCase() : c).join("");
    for (const url of [scheme.toUpperCase() + ":x", mixed + ":x", " " + scheme + ":x", "\t\n\r " + scheme + ":x", "\u0000\u0001\u001f" + scheme + ":x",
      scheme.slice(0, 2) + "\t" + scheme.slice(2) + ":x", scheme.slice(0, 3) + "\r\n" + scheme.slice(3) + ":x", scheme + "\n:x",
      "\u00a0" + scheme + ":x", "\ufeff" + scheme + ":x", "\u200b" + scheme + ":x", scheme + " :x", scheme + "%3Ax", "url:" + scheme + ":x"]) {
      assert.throws(() => checkUrl(url), refused, JSON.stringify(url));
    }
  }
});

test("what is no absolute URL is refused with the same code", () => {
  for (const url of ["", " ", "nope", "example.org/x", "/etc/passwd", "\\\\server\\share", "//example.org/", "http://"]) assert.throws(() => checkUrl(url), refused, JSON.stringify(url));
});
