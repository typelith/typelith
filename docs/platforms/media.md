# Media

This document covers images, audio and video playback, recording and the camera: what each platform supports, the limits, and the obligations that come with the bundled decoder. It is for application writers and packagers.

## Support

| Feature | Android | Linux | Web | macOS | iOS, Windows |
| --- | --- | --- | --- | --- | --- |
| Audio playback | yes | yes | yes | no | planned |
| Audio recording | yes | no | yes | no | planned |
| PCM capture (`openPcmStream`) | no | no | no | no | planned |
| Video playback | yes | yes | yes | no | planned |
| Picture in picture | no | none | yes | no | planned |
| Camera capture | yes | permission query only | yes | yes | planned |
| Camera preview | yes | no | yes | yes | planned |
| Barcode scan | QR only | no | browser `BarcodeDetector` | the formats the camera offers | planned |
| Image probe and resize | yes | yes | yes | yes | yes |

The rows are `@lapisui/audio`, `@lapisui/video`, `@lapisui/camera` and `@typelith/image`. "no" and "planned" reject with `NOT_IMPLEMENTED`, "none" with `UNSUPPORTED_OS`; [platforms](overview.md) defines both.

## Images: `@typelith/image`

It needs no user interface and no Lapis UI.

```ts
import { probeImage, resizeImage } from "@typelith/image";

const { mime, width, height } = await probeImage(file);   // header only
const small = await resizeImage(file, { maxSide: 1568, format: "jpeg", quality: 85 });
```

- Input is a `Blob` or `Uint8Array` holding PNG, JPEG, WebP or GIF. The type is detected from content.
- Width and height are the displayed size, after EXIF orientation. The result of a resize is already upright.
- Images are only reduced, never enlarged. An animation gives its first frame.
- The native implementation keeps the color profile. The web one draws through a canvas and does not write the source profile to the result. Other metadata, including location and camera, is dropped.
- JPEG output fills transparency with white. WebP output is lossless natively.

| Limit | Native | Web |
| --- | --- | --- |
| File size | 64 MiB | 64 MiB |
| Decode memory | 256 MiB per image, checked from the header before allocation | 64 M pixels per image |
| Concurrent images | 2; the rest queue | decided by the browser |

Errors are `ImageError` with `ERR_IMAGE_TYPE`, `ERR_IMAGE_SIZE` or `ERR_IMAGE_DATA`. A bad option is a `RangeError`. The native implementation is `crates/lith-image` and is linked only into programs that import the package.

## Linux decoding: `liblapis_av.so`

Linux playback uses a replaceable shared library that wraps the FFmpeg 9.0.3 decoders (`crates/lapis-av`). The program feeds it bytes through its own read callback. The library opens no paths or URLs, does no networking and does not encode. Sound goes to PulseAudio.

| Kind | Supported |
| --- | --- |
| Containers | MOV/MP4, Matroska/WebM, MP3, FLAC, Ogg, WAV, AAC, MPEG-TS, AVI |
| Video | H.264, HEVC, VP8, VP9, MPEG-4 Part 2, MPEG-2 |
| Audio | AAC (with LATM), MP3, AC-3, E-AC-3, DTS, TrueHD, MLP, FLAC, ALAC, Opus, Vorbis, common PCM layouts |

AV1 is not supported. There is no hardware decoding, HDR display or tone mapping. HLG is shown as an ordinary BT.2020 picture; PQ is refused. The library is for Linux only.

Limits: 32 streams, 16 MiB per packet, 128 MiB per allocation, 64 MiB read per call. The caller sets the maximum picture size. Exceeding a limit is `TOO_LARGE`; decoding does not continue.

### Building

On Linux, with GNU make, tar, xz, readelf and curl; x86-64 also needs nasm.

```sh
target=x86_64-unknown-linux-gnu
export LITH_HOME="$(node tools/lith-native.mjs prefix)"
node tools/build/linux-sysroot.mjs "${target%%-*}" "$LITH_HOME/lib/lith/$target/sysroot"
node tools/lith-native.mjs archive --target "$target"
node crates/lapis-av/native/build.mjs "$target"
```

`--from DIR` takes the FFmpeg tarball from a local directory; its SHA-256 is checked either way. `--without h264,hevc,aac` drops decoders. `--sanitize` builds with AddressSanitizer and UndefinedBehaviorSanitizer and runs the tests without replacing the installed library. `lith build` copies the library next to the executable when the program uses it.

### Distributing

FFmpeg is LGPL 2.1 or later. When you ship the library:

- ship it beside the program together with the license notices of `lith build --release` ([licenses](../toolchain/licenses.md)); add them by hand for development builds,
- provide the complete corresponding source and build scripts for that exact library,
- let users replace it with one that has the same interface, and allow modification and reverse engineering for debugging it.

H.264, HEVC and AAC may need patent licenses in some countries and uses. Build with `--without` to remove them.

## Android video

Android reads the decoder's output planes directly, without the system compositor. 8-bit `YUV_420_888` works on all supported versions; 10-bit P010 needs API 31. A device may be unable to deliver HLG frames; the failure then carries `unsupportedMedia` with `transfer: "hlg"`, so ask the server for an SDR version. PQ is refused.

A seekable file is prepared with `MediaPlayer`. A stream is read from one GET request.

## Cleartext HTTP on Android

Audio and video refuse `http://` by default. Declare exceptions in the `.app.json` of the project:

```json
{ "android": { "cleartextMedia": ["nas.local", "192.168.1.20", "*.home.arpa", "100.64.0.0/10"] } }
```

- Entries are hosts, `*.domain` or CIDR networks, without scheme, port or path. `*` and public IP addresses are rejected. A network must lie within a local range or `100.64.0.0/10`.
- The string `"local-network"` permits loopback, the private ranges and link-local addresses.
- A declared host name may be played wherever it resolves.
- Any CIDR network, or `"local-network"`, opens cleartext HTTP for the whole application, because Android's network security configuration cannot express networks. The player still checks the rules on every redirect and reconnect.
- The player never follows a redirect from HTTPS to HTTP.

`player.connection()` returns `{ encrypted }`, or `null` for local input. An application must show that a connection is unencrypted when `encrypted` is `false`.

## Streaming while transcoding (Android and Linux)

A server may transcode on the fly from a start time, such as `/movie?start=90`, and send one fragmented MP4 (`empty_moov`, then `moof`/`mdat` pairs).

- Answer `200` with `Accept-Ranges: none`, no `Content-Length` and chunked transfer. Stop transcoding when the connection closes.
- `progress().duration` is `null` and `position` starts at zero. `seek()` rejects with `UNSUPPORTED_OPTION`; open a new player with a new start time instead.
- A read that receives nothing for 30 seconds fails with `TIMED_OUT`.
- After `ended` or `failed` the last picture stays until `close()`.

A player that cannot decode reports `UNSUPPORTED_OPTION` with `unsupportedMedia`. An application can retry once with a server-side conversion request.

## Camera

```ts
import { open } from "@lapisui/camera";
import { showPreview } from "@lapisui/camera/preview";
import { scan } from "@lapisui/camera/scanner";

const session = await open();
const hide = showPreview(session, element);
for await (const { value } of await scan(session)) { handle(value); break; }
hide();
await session.close();
```

- A denied permission gives `PERMISSION_DENIED`, also when Android no longer shows the dialog. Offer another way in.
- On Android the camera is released when the application leaves the foreground and reopened when it returns. `capture()` fails with `HARDWARE_UNAVAILABLE` meanwhile.
- On macOS `open` needs a nonempty `NSCameraUsageDescription` in Info.plist, otherwise it gives `BUNDLE_REQUIRED`. When the camera is unplugged or taken away, the session ends with `HARDWARE_UNAVAILABLE`; open a new one.
- The preview fills its element, cropped to its shape, above the background and below children. The front camera is mirrored.
- Scanned content comes from a stranger. Validate it and do not log it. The framework writes neither frames nor results to disk.
- Android reads QR codes only. Recognition runs on a background thread and drops frames while busy, so the preview is not held back. No Google services are needed.
- The camera classes, the barcode library and the camera permission are added to an APK only when the program imports the modules.

For a QR code that this scanner reads well, show pure black on white with a quiet zone of four modules, at whole logical pixels per module (at least four), without smoothing, tint or logo.
