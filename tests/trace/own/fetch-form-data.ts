const B = "----form-boundary-0123456789abcdef";
const TYPE = "multipart/form-data; boundary=" + B;
const show = async (form: FormData): Promise<void> => {
  for (const [name, v] of form) {
    if (typeof v === "string") console.log(JSON.stringify(name), JSON.stringify(v));
    else console.log(JSON.stringify(name), "file", JSON.stringify(v.name), JSON.stringify(v.type), v.size, JSON.stringify(await v.text()));
  }
  console.log("--");
};
const post = (body: BodyInit, type?: string): Request =>
  new Request("http://localhost/", { method: "POST", body, headers: type === undefined ? {} : { "content-type": type } });
const attempt = async (name: string, f: () => Promise<FormData>): Promise<void> => {
  try { await f(); console.log(name, "ok"); } catch (e) { console.log(name, e instanceof Error ? e.name : "?"); }
};

// what our own FormData writes comes back
const form = new FormData();
form.append("text", "héllo\nworld");
form.append("empty", "");
form.append("text", "second");
form.append('quo"te\r\nline', "v");
form.append("file", new File(["a\r\nb", new Uint8Array([0, 200, 13, 10, 45, 45])], 'na"me.bin', { type: "application/x-thing" }));
form.append("blob", new Blob(["{}"], { type: "application/json" }));
form.append("none", new File([], "empty.txt"));
await show(await post(form).formData());
await show(await new Response(form).formData());

// a body written by hand: other headers, a part without a type, text that looks like a delimiter
const lines = (...parts: string[]): string => parts.join("\r\n");
await show(await post(lines(
  "--" + B, 'CONTENT-disposition: form-data; name="a"', "X-Other: 1", "", "1", "2", "--other", "",
  "--" + B, 'Content-Disposition: form-data; name="f"; filename="x.txt"', "", "\r\r\n-", 
  "--" + B, 'Content-Disposition: form-data; name="g"; filename="y.png"', "Content-Type: image/png", "", "png",
  "--" + B + "--", ""), TYPE).formData());
await show(await post(lines("preamble", "--" + B, "Content-Disposition:form-data;name=\"a\\\";filename=old;filename*=UTF-8''x%20%C3%A9.txt", "", "\ufeffv", "--" + B + "-- epilogue"), TYPE).formData());
await show(await post("--" + B + "--\r\n", TYPE).formData());
await show(await post(lines("--" + B, 'Content-Disposition: form-data; name="q"', "", "quoted", "--" + B + "--", ""),
  `Multipart/Form-Data; charset=utf-8; boundary="${B}"`).formData());

// application/x-www-form-urlencoded
await show(await post(new URLSearchParams([["a", "1 2"], ["b", "é&="], ["a", "3"]])).formData());
await show(await post("x=1&&y&z=%41%zz+", "application/x-www-form-urlencoded; charset=UTF-8").formData());
await show(await post("", "application/x-www-form-urlencoded").formData());

// a stream, and a body that is used up
const chunks = lines("--" + B, 'Content-Disposition: form-data; name="s"', "", "streamed", "--" + B + "--", "");
await show(await new Response(new ReadableStream<Uint8Array>({
  start(c) { for (const ch of new TextEncoder().encode(chunks)) c.enqueue(new Uint8Array([ch])); c.close(); },
}), { headers: { "content-type": TYPE } }).formData());
const once = post(form);
await once.formData();
console.log(once.bodyUsed);
await attempt("twice", () => once.formData());

await attempt("no type", () => post(new Uint8Array(3)).formData());
await attempt("json", () => post("{}", "application/json").formData());
await attempt("no boundary", () => post("x", "multipart/form-data").formData());
await attempt("wrong boundary", () => post(chunks, TYPE + "x").formData());
await attempt("cut", () => post(chunks.slice(0, -20), TYPE).formData());
await attempt("cut headers", () => post("--" + B + "\r\nContent-Disposition: form-data; name=", TYPE).formData());
await attempt("no name", () => post(lines("--" + B, "Content-Disposition: form-data", "", "v", "--" + B + "--", ""), TYPE).formData());
await attempt("no header", () => post(lines("--" + B, "", "v", "--" + B + "--", ""), TYPE).formData());
await attempt("not a form", () => post("hello", TYPE).formData());
