// Typed ports of websockets/*.any.js against a loopback server (the converter starts it). Sections are headed by the
// upstream file. onopen/onmessage/onclose stand for upstream's addEventListener, so the event types are the declared ones.
import { readFileSync } from "lith:fs";
import { env } from "lith:process";
import { assert_equals, assert_greater_than, assert_throws_dom, assert_true, assert_false, assert_unreached, async_test, file, run, test } from "./harness.js";

const BASE = readFileSync(env["LITH_EXT_INPUT"] ?? "", "utf8").trim();
const opened: WebSocket[] = [];

function track(ws: WebSocket): WebSocket {
  opened.push(ws);
  return ws;
}
function plain(): WebSocket { return track(new WebSocket(BASE + "/echo")); }
function withProtocol(): WebSocket { return track(new WebSocket(BASE + "/echo", "echo")); }
/** Handlers are removed first, so a late event cannot count for the next test. */
function cleanup(): void {
  for (const ws of opened) {
    ws.onopen = null;
    ws.onmessage = null;
    ws.onclose = null;
    ws.onerror = null;
    ws.close();
  }
  opened.length = 0;
}

/** Open, close with what `close` passes, then check the close event. */
function closing(name: string, close: (ws: WebSocket) => void, check: (ws: WebSocket, e: CloseEvent) => void): void {
  async_test(name, (t) => {
    const ws = plain();
    let isOpenCalled = false;
    ws.onopen = t.step((_: Event) => {
      close(ws);
      isOpenCalled = true;
    });
    ws.onclose = t.step((e: CloseEvent) => {
      assert_true(isOpenCalled, "WebSocket connection should be open");
      check(ws, e);
      t.done();
    });
  });
}
function cleanlyClosed(ws: WebSocket, e: CloseEvent): void {
  assert_equals(ws.readyState, 3, "readyState should be 3(CLOSED)");
  assert_equals(e.wasClean, true, "wasClean should be TRUE");
}
/** close() at open has to throw, and no close event may follow. */
function refused(name: string, dom: string, call: (ws: WebSocket) => void): void {
  async_test(name, (t) => {
    const ws = plain();
    ws.onopen = t.step((_: Event) => {
      assert_throws_dom(dom, () => call(ws));
      t.done();
    });
    ws.onclose = t.step((_: CloseEvent) => { assert_unreached("close event should not fire"); });
  });
}

// @wpt websockets/Close-1000-reason.any.js
file("websockets/Close-1000-reason");
closing("close(1000, reason) - CLOSED and wasClean", (ws) => ws.close(1000, "Clean Close"), cleanlyClosed);

// @wpt websockets/Close-1000-verify-code.any.js
file("websockets/Close-1000-verify-code");
closing("close(1000, reason) - code and reason", (ws) => ws.close(1000, "Clean Close"), (_, e) => {
  assert_equals(e.code, 1000, "CloseEvent.code should be 1000");
  assert_equals(e.reason, "Clean Close", "CloseEvent.reason should be the same as the reason sent in close");
});

// @wpt websockets/Close-1000.any.js
file("websockets/Close-1000");
closing("close(1000) - CLOSED and wasClean", (ws) => ws.close(1000), cleanlyClosed);

// @wpt websockets/Close-1005-verify-code.any.js
file("websockets/Close-1005-verify-code");
closing("close() - return close code is 1005", (ws) => ws.close(), (_, e) => {
  assert_equals(e.code, 1005, "CloseEvent.code should be 1005");
  assert_equals(e.reason, "", "CloseEvent.reason should be empty");
});

// @wpt websockets/Close-1005.any.js
file("websockets/Close-1005");
refused("close(1005) - reserved code", "InvalidAccessError", (ws) => ws.close(1005, "1005 - reserved code"));

// @wpt websockets/Close-2999-reason.any.js
file("websockets/Close-2999-reason");
refused("close(2999, reason)", "InvalidAccessError", (ws) => ws.close(2999, "Close not in range 3000-4999"));

// @wpt websockets/Close-3000-reason.any.js
file("websockets/Close-3000-reason");
closing("close(3000, reason) - CLOSED and wasClean", (ws) => ws.close(3000, "Clean Close with code - 3000"), cleanlyClosed);

// @wpt websockets/Close-3000-verify-code.any.js
file("websockets/Close-3000-verify-code");
closing("close(3000, reason) - return code is 3000", (ws) => ws.close(3000, "Clean Close"), (_, e) => {
  assert_equals(e.code, 3000, "CloseEvent.code should be 3000");
});

// @wpt websockets/Close-4999-reason.any.js
file("websockets/Close-4999-reason");
closing("close(4999, reason) - CLOSED and wasClean", (ws) => ws.close(3000, "Clean Close with code - 4999"), cleanlyClosed);

// @wpt websockets/Close-Reason-124Bytes.any.js
file("websockets/Close-Reason-124Bytes");
refused("reason more than 123 bytes - SYNTAX_ERR", "SyntaxError", (ws) => {
  const reason = "0123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123";
  assert_equals(reason.length, 124);
  ws.close(1000, reason);
});

// @wpt websockets/Close-delayed.any.js
file("websockets/Close-delayed");
async_test("close should not emit until handshake completes", (t) => {
  const ws = track(new WebSocket(BASE + "/delayed-passive-close"));
  let startTime = 0;
  let isOpenCalled = false;
  ws.onopen = t.step((_: Event) => {
    startTime = performance.now();
    ws.close();
    isOpenCalled = true;
  });
  ws.onclose = t.step((e: CloseEvent) => {
    const elapsed = performance.now() - startTime;
    assert_true(isOpenCalled, "WebSocket connection should be open");
    assert_equals(ws.readyState, 3, "readyState should be 3(CLOSED)");
    assert_equals(e.wasClean, true, "wasClean should be TRUE");
    assert_greater_than(elapsed, 899, "one second should have elapsed");
    t.done();
  });
});

// @wpt websockets/Close-onlyReason.any.js
// @dropped all: close("reason") is a type error

// @wpt websockets/Close-readyState-Closed.any.js
file("websockets/Close-readyState-Closed");
closing("readyState CLOSED and wasClean", (ws) => ws.close(), cleanlyClosed);

// @wpt websockets/Close-readyState-Closing.any.js
file("websockets/Close-readyState-Closing");
closing("readyState CLOSING just before onclose", (ws) => {
  ws.close();
  assert_equals(ws.readyState, 2, "readyState should be 2(CLOSING)");
}, (_, _e) => {});

// @wpt websockets/Close-reason-unpaired-surrogates.any.js
file("websockets/Close-reason-unpaired-surrogates");
closing("close(reason with unpaired surrogates)", (ws) => ws.close(1000, "\uD807"), (_, e) => {
  assert_equals(e.reason, "\uFFFD", "reason replaced with replacement character");
});

// @wpt websockets/Close-server-initiated-close.any.js
file("websockets/Close-server-initiated-close");
closing("server initiated close", (ws) => ws.send("Goodbye"), cleanlyClosed);

// @wpt websockets/Close-undefined.any.js
file("websockets/Close-undefined");
closing("close(undefined)", (ws) => ws.close(undefined), (_, _e) => {});

// @wpt websockets/Create-asciiSep-protocol-string.any.js
file("websockets/Create-asciiSep-protocol-string");
test("protocol string with an ascii separator character - SYNTAX_ERR", () => {
  assert_throws_dom("SyntaxError", () => { track(new WebSocket(BASE + "/echo", "/echo")); });
});

// @wpt websockets/Create-http-urls.any.js
file("websockets/Create-http-urls");
test("both HTTP schemes are supported", () => {
  const rest = BASE.slice(2);
  let ws = track(new WebSocket("http" + rest + "/"));
  assert_equals(ws.url, "ws" + rest + "/");
  ws.close();
  ws = track(new WebSocket("https" + rest + "/"));
  assert_equals(ws.url, "wss" + rest + "/");
  ws.close();
});

// @wpt websockets/Create-invalid-urls.any.js
file("websockets/Create-invalid-urls");
const host = BASE.slice(5);
const origin = "http://" + host;
for (const input of ["ws://foo bar.com/", "wss://foo bar.com/", "ftp://" + host + "/", "mailto:example@example.org", "about:blank", origin + "/#", origin + "/#test", "#test"]) {
  test("new WebSocket(\"" + input + "\") should throw a SyntaxError", () => {
    assert_throws_dom("SyntaxError", () => { track(new WebSocket(input)); });
  });
}

// @wpt websockets/Create-nonAscii-protocol-string.any.js
file("websockets/Create-nonAscii-protocol-string");
test("protocol string with non-ascii values - SYNTAX_ERR", () => {
  assert_throws_dom("SyntaxError", () => { track(new WebSocket(BASE + "/echo", "\u0080echo")); });
});

// @wpt websockets/Create-protocol-with-space.any.js
file("websockets/Create-protocol-with-space");
test("protocol string with a space - SYNTAX_ERR", () => {
  assert_throws_dom("SyntaxError", () => { track(new WebSocket(BASE + "/echo", "ec ho")); });
});

// @wpt websockets/Create-protocols-repeated-case-insensitive.any.js
file("websockets/Create-protocols-repeated-case-insensitive");
test("protocols repeated with different case - SYNTAX_ERR", () => {
  assert_throws_dom("SyntaxError", () => { track(new WebSocket(BASE + "/echo", ["echo", "eCho"])); });
});

// @wpt websockets/Create-protocols-repeated.any.js
file("websockets/Create-protocols-repeated");
test("protocols repeated - SYNTAX_ERR", () => {
  assert_throws_dom("SyntaxError", () => { track(new WebSocket(BASE + "/echo", ["echo", "echo"])); });
});

// @wpt websockets/Create-url-with-space.any.js
file("websockets/Create-url-with-space");
test("URL with a space - SYNTAX_ERR", () => {
  assert_throws_dom("SyntaxError", () => { track(new WebSocket("ws://web platform.test:80/echo")); });
});

/** Upstream's "valid URL" shape: check while open, close, then the close must be clean. */
function opening(name: string, make: () => WebSocket, atOpen: (ws: WebSocket) => void): void {
  async_test(name, (t) => {
    const ws = make();
    let isOpenCalled = false;
    ws.onopen = t.step((_: Event) => {
      atOpen(ws);
      ws.close();
      isOpenCalled = true;
    });
    ws.onclose = t.step((e: CloseEvent) => {
      assert_true(isOpenCalled, "WebSocket connection should be open");
      assert_equals(e.wasClean, true, "wasClean should be true");
      t.done();
    });
  });
}

// @wpt websockets/Create-valid-url-array-protocols.any.js
file("websockets/Create-valid-url-array-protocols");
opening("array of protocol strings", () => track(new WebSocket(BASE + "/echo", ["echo", "chat"])), (ws) => {
  assert_equals(ws.readyState, 1, "readyState should be 1(OPEN)");
});

// @wpt websockets/Create-valid-url-binaryType-blob.any.js
file("websockets/Create-valid-url-binaryType-blob");
opening("binaryType is blob after the connection is established", plain, (ws) => {
  assert_equals(ws.binaryType, "blob", "binaryType should be set to Blob");
});

// @wpt websockets/Create-valid-url-protocol-empty.any.js
file("websockets/Create-valid-url-protocol-empty");
test("protocol is empty before the connection is established", () => {
  const ws = withProtocol();
  assert_equals(ws.protocol, "", "protocol should be empty");
  ws.close();
});

// @wpt websockets/Create-valid-url-protocol-setCorrectly.any.js
file("websockets/Create-valid-url-protocol-setCorrectly");
opening("protocol is set", withProtocol, (ws) => {
  assert_equals(ws.protocol, "echo", "protocol should be set to echo");
});

// @wpt websockets/Create-valid-url-protocol-string.any.js
file("websockets/Create-valid-url-protocol-string");
opening("valid URL and protocol string", withProtocol, (ws) => {
  assert_equals(ws.readyState, 1, "readyState should be 1(OPEN)");
});

// @wpt websockets/Create-valid-url-protocol.any.js
file("websockets/Create-valid-url-protocol");
opening("valid URL and a protocol string", withProtocol, (ws) => {
  assert_equals(ws.readyState, 1, "readyState should be 1(OPEN)");
});

// @wpt websockets/Create-valid-url.any.js
file("websockets/Create-valid-url");
opening("valid URL", plain, (ws) => {
  assert_equals(ws.readyState, 1, "readyState should be 1(OPEN)");
});

/** Send at open, check the echo, close, check the close. */
function echoing(name: string, send: (ws: WebSocket) => void, received: (data: string | ArrayBuffer | Uint8Array | Blob) => void): void {
  async_test(name, (t) => {
    const ws = plain();
    let isOpenCalled = false;
    let isMessageCalled = false;
    ws.onopen = t.step((_: Event) => {
      send(ws);
      isOpenCalled = true;
    });
    ws.onmessage = t.step((e: MessageEvent) => {
      isMessageCalled = true;
      received(e.data);
      ws.close();
    });
    ws.onclose = t.step((e: CloseEvent) => {
      assert_true(isOpenCalled, "WebSocket connection should be open");
      assert_true(isMessageCalled, "message should be received");
      assert_equals(e.wasClean, true, "wasClean should be true");
      t.done();
    });
  });
}
function textEcho(name: string, data: string, buffered: number): void {
  echoing(name, (ws) => {
    ws.send(data);
    assert_equals(ws.bufferedAmount, buffered);
  }, (got) => assert_equals(got, data));
}

// @wpt websockets/Send-0byte-data.any.js
file("websockets/Send-0byte-data");
textEcho("send 0 byte data", "", 0);

// @wpt websockets/Send-65K-data.any.js
file("websockets/Send-65K-data");
textEcho("send 65K data", "c".repeat(65000), 65000);

// @wpt websockets/Send-before-open.any.js
file("websockets/Send-before-open");
test("send before open - INVALID_STATE_ERR", () => {
  const ws = plain();
  assert_throws_dom("InvalidStateError", () => ws.send("Message to send"));
});

function bytesLength(data: string | ArrayBuffer | Uint8Array | Blob): number {
  return data instanceof ArrayBuffer ? data.byteLength : -1;
}
function binaryEcho(name: string, size: number): void {
  echoing(name, (ws) => {
    ws.binaryType = "arraybuffer";
    ws.send(new ArrayBuffer(size));
    assert_equals(ws.bufferedAmount, size);
  }, (got) => assert_equals(bytesLength(got), size));
}

// @wpt websockets/Send-binary-65K-arraybuffer.any.js
file("websockets/Send-binary-65K-arraybuffer");
binaryEcho("send 65K binary data - ArrayBuffer", 65000);

// @wpt websockets/Send-binary-arraybuffer.any.js
file("websockets/Send-binary-arraybuffer");
binaryEcho("send binary data - ArrayBuffer", 15);

function viewEcho(name: string, view: () => Uint8Array): void {
  const sent = view();
  echoing(name, (ws) => {
    ws.binaryType = "arraybuffer";
    ws.send(sent);
  }, (got) => {
    if (!(got instanceof ArrayBuffer)) assert_unreached("not an ArrayBuffer");
    else {
      const result = new Uint8Array(got);
      for (let i = 0; i < result.length; i++) assert_equals(result[i], sent[i], "ArrayBufferView returned is the same");
    }
  });
}

// @wpt websockets/Send-binary-arraybufferview-uint8-offset-length.any.js
file("websockets/Send-binary-arraybufferview-uint8-offset-length");
viewEcho("Uint8Array with offset and length", () => {
  const view = new Uint8Array(new ArrayBuffer(8), 2, 4);
  for (let i = 0; i < 8; i++) view[i] = i;
  return view;
});

// @wpt websockets/Send-binary-arraybufferview-uint8-offset.any.js
file("websockets/Send-binary-arraybufferview-uint8-offset");
viewEcho("Uint8Array with offset", () => {
  const view = new Uint8Array(new ArrayBuffer(8), 2);
  for (let i = 0; i < 8; i++) view[i] = i;
  return view;
});

// @wpt websockets/Send-binary-blob.any.js
file("websockets/Send-binary-blob");
echoing("send binary data - Blob", (ws) => {
  ws.binaryType = "blob";
  ws.send(new Blob(["\0".repeat(65000)]));
}, (got) => {
  assert_true(got instanceof Blob);
  assert_equals(got instanceof Blob ? got.size : -1, 65000);
});

// @wpt websockets/Send-data.any.js
file("websockets/Send-data");
textEcho("send data", "Message to send", 15);

// @wpt websockets/Send-null.any.js
// @dropped all: send(null) is a type error

// @wpt websockets/Send-paired-surrogates.any.js
file("websockets/Send-paired-surrogates");
textEcho("send paired surrogates", "\uD801\uDC07", 4);

// @wpt websockets/Send-unicode-data.any.js
file("websockets/Send-unicode-data");
textEcho("send unicode data", "¥¥¥¥¥¥", 12);

// @wpt websockets/Send-unpaired-surrogates.any.js
file("websockets/Send-unpaired-surrogates");
echoing("send unpaired surrogates", (ws) => ws.send("\uD807"), (got) => assert_equals(got, "\uFFFD"));

// @wpt websockets/binaryType-wrong-value.any.js
// @dropped all: assigning another string to binaryType is a type error

// @wpt websockets/close-invalid.any.js
// @dropped 2 close("string") and close(null) are type errors
file("websockets/close-invalid");
interface Bad { code: number; label: string }
const badCodes: Bad[] = [{ code: 0, label: "0" }, { code: 500, label: "500" }, { code: NaN, label: "NaN" }, { code: 0x10000 + 1000, label: "2**16+1000" }];
for (const bad of badCodes) {
  test(bad.label + " on a websocket", () => {
    const ws = plain();
    assert_throws_dom("InvalidAccessError", () => ws.close(bad.code));
  });
}

// @wpt websockets/interfaces/WebSocket/close/close-connecting-async.any.js
file("websockets/interfaces/WebSocket/close/close-connecting-async");
async_test("close event should be fired asynchronously when connecting", (t) => {
  const ws = track(new WebSocket(BASE + "/handshake_sleep_2"));
  let closeMethodReturned = false;
  let errorEventSeen = false;
  let closeEventSeen = false;
  ws.onerror = t.step((_: Event) => {
    assert_true(closeMethodReturned, "ws.close() should have returned");
    assert_false(errorEventSeen, "error event should only fire once");
    errorEventSeen = true;
    assert_false(closeEventSeen, "error event should come before close event");
  });
  ws.onclose = t.step((_: CloseEvent) => {
    assert_true(closeMethodReturned, "ws.close() should have returned");
    assert_true(errorEventSeen, "error event should have fired");
    assert_false(closeEventSeen, "close event should only fire once");
    closeEventSeen = true;
    assert_equals(ws.readyState, WebSocket.CLOSED, "readyState should be CLOSED");
    t.done();
  });
  assert_equals(ws.readyState, WebSocket.CONNECTING, "readyState should be CONNECTING");
  ws.close();
  closeMethodReturned = true;
  assert_equals(ws.readyState, WebSocket.CLOSING, "readyState should be CLOSING");
});

// @wpt websockets/send-many-64K-messages-with-backpressure.any.js
file("websockets/send-many-64K-messages-with-backpressure");
async_test("sending 50 messages of size 65536 with backpressure applied should not hang", (t) => {
  const message = new Uint8Array(65536);
  const ws = track(new WebSocket(BASE + "/receive-many-with-backpressure"));
  let isOpen = false;
  let responses = 0;
  ws.onopen = t.step((_: Event) => {
    isOpen = true;
    for (let i = 0; i < 50; i++) ws.send(message);
  });
  ws.onmessage = t.step((e: MessageEvent) => {
    assert_equals(e.data, "65536", "size must match");
    if (++responses === 50) ws.close();
  });
  ws.onclose = t.step((e: CloseEvent) => {
    assert_true(isOpen, "connection should have been opened");
    assert_true(e.wasClean, "close should be clean");
    t.done();
  });
});

run(cleanup);
