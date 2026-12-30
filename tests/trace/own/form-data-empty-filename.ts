// @deviation: R19 — a part of a multipart body with an empty file name is a File
const form = new FormData();
form.append("empty", new File(["x"], ""));
form.append("blob", new Blob(["y"]), "");
form.append("text", "z");
const back = await new Response(form).formData();
for (const [name, value] of back) console.log(name, typeof value === "string" ? value : [value instanceof File, value.name, await value.text()].join());
