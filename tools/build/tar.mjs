// The same bytes for the same members: no times, owners or order of a directory.

/** One ustar of `members` ({ name, data, executable }), sorted by name. */
export function tar(members) {
  const blocks = [];
  for (const { name, data, executable = false } of [...members].sort((a, b) => a.name < b.name ? -1 : 1)) {
    // A long name is split at a directory: 155 bytes, 100 bytes
    const cut = Buffer.byteLength(name) <= 100 ? -1 : name.indexOf("/", name.length - 101);
    const [dir, file] = cut < 0 ? ["", name] : [name.slice(0, cut), name.slice(cut + 1)];
    if (Buffer.byteLength(file) > 100 || Buffer.byteLength(dir) > 155) throw Error("name too long for a release: " + name);
    const header = Buffer.alloc(512);
    const octal = (value, at, length) => header.write(value.toString(8).padStart(length - 1, "0"), at, "ascii");
    header.write(file, 0);
    octal(executable ? 0o755 : 0o644, 100, 8); octal(0, 108, 8); octal(0, 116, 8); octal(data.length, 124, 12); octal(0, 136, 12);
    header.write("        0", 148, "ascii");
    header.write("ustar\0" + "00", 257, "ascii");
    header.write(dir, 345);
    header.write(header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0") + "\0 ", 148, "ascii");
    blocks.push(header, data, Buffer.alloc(-data.length & 511));
  }
  return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}
