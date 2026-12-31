import { type FieldTable, type SerdeWriter, TokenReader, TAG_MAP, TAG_NUMBER, base64, failSerde, parseBigIntText, unbase64 } from "@typelith/std/src/lith/serde-cursor.ts";

class JsonReader extends TokenReader {
  override openMap() {
    if (this.tag() !== TAG_MAP) failSerde("$", "object", this.saveMark());
    return super.openMap();
  }
  override mapNextField(state: number, fields: FieldTable) {
    const id = super.mapNextField(state, fields);
    // TextEncoder maps every lone surrogate to U+FFFD, native JSON compares the actual units.
    return id >= 0 && fields.names[id] !== this.key() ? fields.names.indexOf(this.key()) : id;
  }
  protected override readBig(sized: boolean): bigint {
    if (sized && this.tag() === TAG_NUMBER) return super.readBig(sized);
    const mark = this.saveMark();
    return parseBigIntText(this.readString(), mark);
  }
  override readBytes() {
    const mark = this.saveMark(), s = this.readString();
    try { return unbase64(s); }
    catch { return failSerde("$", "base64", mark); }
  }
}

// lith-core/json.rs Tape::scan numbers tokens in preorder from zero. Each opening
// bracket, key (including duplicates), and scalar takes one slot. No closing
// token: a container ends at the first slot after its subtree. Syntax errors
// precede all reads and use offset 0 with a UTF-16 position inside the message.
export function jsonReader(s: string) {
  const tape = new JsonReader(), stack: boolean[] = [];
  let p = 0;
  function error(msg?: string): never {
    if (!msg && /[-0-9]/.test(s.charAt(p))) msg = "Unexpected number";
    if (!msg && s[p] === '"') msg = "Unexpected string";
    if (msg) {
      const lines = s.slice(0, p).split(/\r\n?|\n/);
      const suffix = msg.endsWith("after JSON") ? "" : " in JSON";
      return failSerde("$", msg + suffix + " at position " + p + " (line " + lines.length +
        " column " + (lines.at(-1)!.length + 1) + ")", 0);
    }
    if (p === s.length) return failSerde("$", "Unexpected end of JSON input", 0);
    const left = s.length >= 21 && p >= 10, right = s.length >= 21 && p + 10 < s.length;
    const head = ["undefined", "NaN", "Infinity", "[object Object]"].includes(s) ? "" : "Unexpected token '" + s[p] + "', ";
    return failSerde("$", head + (left ? "..." : "") + '"' + s.slice(left ? p - 10 : 0, right ? p + 10 : s.length) +
      '"' + (right ? "..." : "") + " is not valid JSON", 0);
  }
  function eat(c: string) {
    if (s[p] !== c) return false;
    p++;
    return true;
  }
  function space() { while (/[ \t\r\n]/.test(s.charAt(p))) p++; }
  function string() {
    const start = p++;
    while (p < s.length) {
      if (eat('"')) {
        tape.scalar(JSON.parse(s.slice(start, p)));
        return;
      }
      if (eat("\\")) {
        if (eat("u")) {
          for (let i = 0; i < 4; i++) {
            if (!/[0-9a-fA-F]/.test(s.charAt(p))) error("Bad Unicode escape");
            p++;
          }
          continue;
        }
        if (p === s.length || s.charCodeAt(p) >= 256) error();
        if (!'"\\/bfnrt'.includes(s[p]!)) error("Bad escaped character");
      } else if (s.charCodeAt(p) < 32) error("Bad control character in string literal");
      p++;
    }
    error("Unterminated string");
  }
  function key(first: boolean) {
    if (s[p] !== '"') error(first ? "Expected property name or '}'" : "Expected double-quoted property name");
    string();
    space();
    if (!eat(":")) error("Expected ':' after property name");
  }
  function digits(msg: string) {
    const start = p;
    while (/[0-9]/.test(s.charAt(p))) p++;
    if (start === p) error(msg);
  }
  for (;;) {
    space();
    const start = p, c = s[p];
    if (eat("{") || eat("[")) {
      const map = c === "{";
      if (map) tape.beginMap();
      else tape.beginArray();
      space();
      if (!eat(map ? "}" : "]")) {
        stack.push(map);
        if (map) key(true);
        continue;
      }
      tape.end();
    } else if (c === '"') string();
    else if (c === "t" || c === "f" || c === "n") {
      for (const ch of c === "t" ? "true" : c === "f" ? "false" : "null") if (!eat(ch)) error();
      tape.scalar(c === "n" ? null : c === "t");
    } else if (eat("-") || /[0-9]/.test(s.charAt(p))) {
      if (eat("0")) {
        if (/[0-9]/.test(s.charAt(p))) error("Unexpected number");
      } else digits("No number after minus sign");
      if (eat(".")) digits("Unterminated fractional number");
      if (eat("e") || eat("E")) {
        if (!eat("+")) eat("-");
        digits("Exponent part is missing a number");
      }
      tape.scalar(Number(s.slice(start, p)));
    } else error();
    for (;;) {
      space();
      if (!stack.length) {
        if (p !== s.length) error("Unexpected non-whitespace character after JSON");
        return tape;
      }
      const map = stack.at(-1);
      if (eat(",")) {
        space();
        if (map) key(false);
        break;
      }
      if (!eat(map ? "}" : "]")) error(map ? "Expected ',' or '}' after property value" : "Expected ',' or ']' after array element");
      stack.pop();
      tape.end();
    }
  }
}

/** The browser has no buffer to write into: the text is joined at the end. */
export class JsonStringWriter implements SerdeWriter<string> {
  private strict: boolean;
  private parts: string[] = [];
  private comma = false;

  constructor(strict: boolean = true) {
    this.strict = strict;
  }

  private emit(text: string, after: boolean): void {
    if (this.comma) this.parts.push(",");
    this.parts.push(text);
    this.comma = after;
  }

  writeNull(): void { this.emit("null", true); }
  writeBool(value: boolean): void { this.emit(value ? "true" : "false", true); }
  writeFloat(value: number): void {
    this.emit(this.strict && !Number.isFinite(value) ? "null" : String(value), true);
  }
  writeInteger(value: number | bigint): void {
    if (typeof value === "bigint") this.writeString(String(value));
    else this.emit(String(value), true);
  }
  writeBytes(value: Uint8Array): void { this.writeString(base64(value)); }
  writeString(value: string): void { this.emit(JSON.stringify(value), true); }

  // Closing a container completes an item in the parent, even for [] or {}.
  beginArray(size: number): void { this.emit("[", false); }
  endArray(): void { this.parts.push("]"); this.comma = true; }
  beginMap(size: number): void { this.emit("{", false); }
  writeKey(key: string): void { this.writeKeyRaw(JSON.stringify(key) + ":"); }
  writeKeyRaw(quotedKeyAndColon: string): void { this.emit(quotedKeyAndColon, false); }
  endMap(): void { this.parts.push("}"); this.comma = true; }
  finish(): string { return this.parts.join(""); }
}
