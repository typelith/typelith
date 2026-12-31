import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as ts from "../../../tools/lib/typescript.mjs";
import { PLATFORM_MODULE_TABLE } from "../../compiler/src/fe/spec/module-keys.ts";
import { exportedNames } from "../../../tools/gates/surface.mjs";

const source = path => readFileSync(new URL("../../std/" + path, import.meta.url), "utf8");

// Resolve the same entries as user imports, including type-only exports.
for (const [specifier, names] of Object.entries({
  "lith:cli": [
    "ArgOption", "ArgToken", "ParseArgsConfig", "ParsedArgs", "StyleOptions",
    "inspect", "isDeepStrictEqual", "parseArgs", "stringWidth", "styleText",
  ],
  "lith:dns": [
    "DnsRecordType", "DnsServer", "MxRecord", "ResolveOptions", "SrvRecord", "resolve",
  ],
  "lith:encoding": [
    "Base64DecoderStream", "Base64EncoderStream", "CharsetDecoder", "CharsetDecoderStream",
    "CharsetEncoder", "CharsetEncoderStream", "HexDecoderStream", "HexEncoderStream",
    "JsonLinesStream", "ServerSentEvent", "ServerSentEventStream", "TextLineStream",
    "decode", "detectBom", "domainToASCII", "domainToUnicode", "encode",
  ],
  "lith:sockets": [
    "ListenOptions", "SecureTransport", "ServerTlsOptions", "Socket", "SocketAddress",
    "SocketDnsOptions", "SocketInfo", "SocketListener", "SocketOptions", "SocketPeerIdentity",
    "TlsOptions", "UDPMessage", "UDPReceivedMessage", "UDPSocket", "UDPSocketOpenInfo",
    "UDPSocketOptions", "connect", "listen",
  ],
  "lith:test": [
    "MockFunction", "TestFunction", "after", "afterEach", "assert", "before", "beforeEach",
    "bench", "deepStrictEqual", "describe", "it", "mock", "strictEqual", "test", "throws",
  ],
})) {
  test(specifier + " public exports", () => {
    const entry = PLATFORM_MODULE_TABLE.get(specifier);
    assert.equal(entry.visibility, "public");
    assert.deepEqual(exportedNames(source(entry.stdRelPath)), names);
  });
}

// Names a statement declares: a variable statement declares one per declarator.
const declaredNames = s => ts.isVariableStatement(s)
  ? s.declarationList.declarations.map(d => d.name.text)
  : [s.name.text];

test("Temporal global subset", () => {
  const lib = ts.parse("lib.esnext.d.ts", source("lib/lib.esnext.d.ts"));
  const temporal = lib.statements.find(s => ts.isModuleDeclaration(s) && s.name.text === "Temporal");
  assert.deepEqual(temporal.body.statements.flatMap(declaredNames).sort(), [
    "CalendarToStringOptions", "DateTimeToStringOptions", "DifferenceOptions", "Duration", "DurationLike",
    "Instant", "InstantToStringOptions", "Now", "NowNamespace", "OverflowOptions", "PlainDate", "PlainDateLike",
    "PlainDateTime", "PlainDateTimeLike", "PlainMonthDay", "PlainMonthDayLike", "PlainTime", "PlainTimeLike",
    "PlainYearMonth", "PlainYearMonthLike", "RelativeTo", "RoundOptions", "TimeToStringOptions",
    "ZonedDateTime", "ZonedDateTimeLike", "ZonedDateTimeOptions", "ZonedDateTimeToStringOptions",
  ]);
});
