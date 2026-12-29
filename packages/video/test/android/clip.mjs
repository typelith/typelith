// A self-contained baseline AVC fixture. Four 64×64 sync samples, two seconds red then two blue.
// The first block of a picture stores limited-range samples literally (I_PCM), the others are predicted from it. Android gives a
// fragmented track buffers of the size a compressed picture can have, so a picture of nothing but I_PCM does not fit. The HLG variant is solid BT.2020 pink.
import assert from "node:assert/strict";

const cat = (...parts) => Buffer.concat(parts.map(p => Buffer.isBuffer(p) ? p : Buffer.from(p)));
const zeros = n => Buffer.alloc(n);
const u16 = n => [n >>> 8, n & 255];
const u32 = n => [...u16(n >>> 16), ...u16(n & 65535)];
function box(name, ...parts) {
  const body = cat(...parts);
  return cat(u32(body.length + 8), name, body);
}
const full = (name, ...parts) => box(name, zeros(4), ...parts);
const table = (name, ...fields) => full(name, u32(1), ...fields.map(u32));
const matrix = [65536, 0, 0, 0, 65536, 0, 0, 0, 1 << 30].flatMap(u32);

function bytes(bits) {
  return Buffer.from(bits.padEnd(Math.ceil(bits.length / 8) * 8, "0").match(/.{8}/g).map(s => parseInt(s, 2)));
}
const sps = cat([0x67, 66, 0xc0, 10], bytes("11" + "011" + "010" + "0" + "00100".repeat(2) + "11001"));
const pps = cat([0x68], bytes("11001110001110001"));

function sample(i, hlg) {
  const pcm = hlg ? [128, 128, 240] : i < 2 ? [81, 90, 240] : [41, 240, 110];
  const pixels = cat(...pcm.map((v, k) => Buffer.alloc(k ? 64 : 256, v)));
  const header = "10111" + "0000" + (i % 2 ? "010" : "1") + "001";
  // I_PCM, then 15 Intra_16x16 blocks: DC prediction, no residual. The two next to the PCM block see 16 coefficients there.
  const rest = Array.from({ length: 15 }, (_, j) => "0010011" + (j === 0 || j === 3 ? "000011" : "1")).join("");
  const nal = cat([0x65], bytes(header + "000011010"), pixels, bytes(rest + "1"));
  return cat(u32(nal.length), nal);
}
const avc = transfer => box("avc1", zeros(6), u16(1), zeros(16), u16(64), u16(64), u32(72 << 16), u32(72 << 16),
  zeros(4), u16(1), zeros(32), u16(24), u16(65535),
  box("avcC", [1, 66, 0xc0, 10, 255, 225], u16(sps.length), sps, [1], u16(pps.length), pps),
  transfer ? box("colr", "nclx", u16(9), u16(transfer), u16(9), [0]) : []);
const ftyp = box("ftyp", "isom", u32(512), "isomiso2avc1mp41");
function movie(offset, transfer, samples) {
  const duration = samples ? 4000 : 0;
  const timing = cat(zeros(8), u32(1000), u32(duration));
  const empty = cat(full("stts", zeros(4)), full("stsc", zeros(4)), full("stsz", zeros(8)), full("stco", zeros(4)));
  const tracks = box("stbl", full("stsd", u32(1), avc(transfer)), samples ? cat(table("stts", 4, 1000), table("stsc", 1, 4, 1),
    full("stsz", u32(0), u32(4), ...samples.map(s => u32(s.length))), table("stco", offset)) : empty);
  const media = box("mdia", full("mdhd", timing, u16(0x55c4), zeros(2)), full("hdlr", zeros(4), "vide", zeros(13)),
    box("minf", box("vmhd", u32(1), zeros(8)), box("dinf", full("dref", u32(1), box("url ", u32(1)))), tracks));
  const track = box("tkhd", u32(7), zeros(8), u32(1), zeros(4), u32(duration), zeros(16), matrix, u32(64 << 16), u32(64 << 16));
  const video = box("trak", track, media);
  const header = full("mvhd", timing, u32(65536), u16(256), zeros(10), matrix, zeros(24), u32(samples ? 2 : 3));
  if (samples) return box("moov", header, video);
  const aac = box("mp4a", zeros(6), u16(1), zeros(8), u16(2), u16(16), zeros(4), u32(48000 << 16),
    full("esds", [3, 25, 0, 2, 0, 4, 17, 0x40, 0x15], zeros(11), [5, 2, 0x11, 0x90, 6, 1, 2]));
  const audio = box("trak", box("tkhd", u32(7), zeros(8), u32(2), zeros(20), u16(256), zeros(2), matrix, zeros(8)),
    box("mdia", full("mdhd", zeros(8), u32(48000), zeros(4), u16(0x55c4), zeros(2)), full("hdlr", zeros(4), "soun", zeros(13)),
      box("minf", full("smhd", zeros(4)), box("dinf", full("dref", u32(1), box("url ", u32(1)))),
        box("stbl", full("stsd", u32(1), aac), empty))));
  const trex = id => full("trex", u32(id), u32(1), zeros(12));
  return box("moov", header, video, audio, box("mvex", trex(1), trex(2)));
}

// One second per moof. Both decode clocks start at one second, independent of the requested film time.
function fragment(i, cut) {
  const frames = Array.from({ length: 10 }, (_, j) => sample(cut || i < 2 ? j % 2 : 2 + j % 2, false));
  const silence = Buffer.from([0x21, 0x10, 4, 0x60, 0x8c, 0x1c]); // AAC-LC stereo, 1024 samples
  const start = Math.round(i * 48000 / 1024), count = Math.round((i + 1) * 48000 / 1024) - start;
  const video = cat(...frames);
  function traf(id, time, duration, sizes, offset) {
    return box("traf", box("tfhd", u32(0x20008), u32(id), u32(duration)), full("tfdt", u32(time)),
      box("trun", u32(0x201), u32(sizes.length), u32(offset), ...sizes.map(u32)));
  }
  const moof = at => box("moof", full("mfhd", u32(i + 1)), traf(1, 1000 + i * 1000, 100, frames.map(f => f.length), at),
    traf(2, 48000 + start * 1024, 1024, Array(count).fill(silence.length), at + video.length));
  // The padding is as large as pictures of a real film: Android reads 64 KB at a time, and more than the film has would wait for its end.
  return cat(moof(moof(0).length + 8), box("mdat", video, ...Array(count).fill(silence)), box("free", zeros(1 << 17)));
}

async function sendStream(res, cut) {
  res.writeHead(200, { "Content-Type": "video/mp4", "Accept-Ranges": "none", "Transfer-Encoding": "chunked" });
  res.write(cat(ftyp, movie(0, 0, null)));
  for (let i = 0; i < 4; i++) {
    if (res.destroyed) return;
    res.write(fragment(i, cut));
    await new Promise(r => setTimeout(r, 250));
  }
  if (!cut) return res.end();
  await new Promise(r => setTimeout(r, 2000));
  res.destroy(); // all four complete fragments, no terminating HTTP chunk
}
function encode(transfer) {
  const samples = [0, 1, 2, 3].map(i => sample(i, transfer === 18));
  const offset = ftyp.length + movie(0, transfer, samples).length + 8;
  return cat(ftyp, movie(offset, transfer, samples), box("mdat", ...samples));
}
export function mp4(pq = false) { return encode(pq ? 16 : 0); }
const sdr = mp4(), hlg = encode(18);
assert.ok(sdr.length < 30000 && hlg.length < 30000);

export function handle(req, res) {
  res.setHeader("Connection", "close"); // one request per socket for the emulator counter
  if (req.url === "/redirect") return res.writeHead(302, { Location: "http://localhost:18087/clip.mp4" }).end();
  if (req.headers["x-lapis-clip"] !== "allowed") return res.writeHead(403).end();
  if (req.url === "/live?start=90" || req.url === "/cut") return sendStream(res, req.url === "/cut");
  const clip = req.url === "/hlg.mp4" ? hlg : sdr;
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
  const start = range ? Number(range[1]) : 0, end = Math.min(Number(range?.[2] || clip.length - 1), clip.length - 1);
  if (start > end) return res.writeHead(416).end();
  res.writeHead(range ? 206 : 200, {
    "Content-Type": "video/mp4", "Accept-Ranges": "bytes", "Content-Length": end - start + 1,
    ...(range ? { "Content-Range": `bytes ${start}-${end}/${clip.length}` } : {}),
  });
  res.end(clip.subarray(start, end + 1));
}
