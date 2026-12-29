// @typelith/image in a program without a user interface: a 24-megapixel PNG becomes a JPEG, and that JPEG a thumbnail.
import { ImageError, probeImage, resizeImage } from "@typelith/image";
import { argv } from "lith:process";
import { readFile } from "lith:fs";

async function failure(f: () => Promise<unknown>): Promise<string> {
  try {
    await f();
    return "no error";
  } catch (e) {
    return e instanceof ImageError ? e.code + " " + e.message : e instanceof Error ? e.name + " " + e.message : "?";
  }
}

const png = await readFile(argv[2]!);
const info = await probeImage(png);
console.log(info.mime + " " + String(info.width) + " " + String(info.height));
const photo = await resizeImage(png, { maxSide: 65535, format: "jpeg" });
const shown = await probeImage(new Blob([photo.data]));
console.log(shown.mime + " " + String(shown.width) + " " + String(shown.height));
for (const format of ["jpeg", "png", "webp"] as const) {
  const small = await resizeImage(new Blob([photo.data]), { maxSide: 320, format, quality: 80 });
  const again = await probeImage(small.data);
  console.log(small.mime + " " + String(small.width) + " " + String(small.height) + " " + String(again.mime === small.mime && again.width === small.width && again.height === small.height && small.data.length < 60000));
}
const many = await Promise.all([1, 2, 3, 4, 5, 6].map((n) => resizeImage(photo.data, { maxSide: n * 100, format: "jpeg" })));
console.log(many.map((m) => String(m.width)).join(" "));
console.log(await failure(() => resizeImage(png.subarray(0, 5000), { maxSide: 10, format: "png" })));
console.log(await failure(() => resizeImage(new TextEncoder().encode("hello"), { maxSide: 10, format: "png" })));
console.log(await failure(() => resizeImage(png, { maxSide: 0, format: "png" })));
const bomb = await readFile(argv[3]!);
console.log((await failure(() => resizeImage(bomb, { maxSide: 10, format: "png" }))).slice(0, 14));
