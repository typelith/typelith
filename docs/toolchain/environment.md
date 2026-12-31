# Environment variables

Every variable that a user of the toolchain, or of a program built with it, can set. `check/config-and-env-sync` compares this page with what the sources read. Variables of the repository's own scripts and tests are described next to those.

Some variables hold a list of words separated by commas, a few of them with a value: `LITH_GC=stress,verify-stack=64`. An unknown word gets one line on stderr. `lith` also names a variable that has no effect because its name is an old one or is one character off.

## Toolchain and cache

| Variable | Effect |
| --- | --- |
| `LITH_HOME` | Toolchain prefix: libraries and archives are taken from it |
| `LITH_DATA_DIR` | Where toolchains are installed; `~/.lith` by default |
| `LITH_TOOLCHAIN` | Set by a `lith` that started another version: the version it chose |
| `LITH_REGISTRY` | OCI registry that toolchains are downloaded from, instead of the configured one or `ghcr.io/typelith/toolchain` |
| `LITH_LLVM` | `bin` directory of an LLVM 23 to use instead of that of the prefix: its programs, and the library and headers beside it in `../lib` and `../include`. Its clang also links for other systems; one that is a wrapper with the paths of its own system, as in Nix, is not fit for that unless the prefix was made with it, because then the prefix has the clang inside |
| `LITH_CACHE_DIR` | Compile cache directory |
| `LITH_CACHE_MAX_GB` | Size limit of the compile cache |
| `LITH_MAX_JOBS` | Number of parallel compile jobs |
| `LITH_VERIFY` | Checks of the compiler itself, a list: `hir` and `mir` run the verifiers of the two representations again, `mir` after each pass of a release build; `cache` also compiles what was found in the cache and compares |
| `LITH_TIMING=1` | Print the time of each phase, the cache hits, the size of the objects, why each runtime shard is linked, and what the passes of a release build did |
| `LITH_TEST_SLOW_MS` | `lith test`: after how many milliseconds a test is reported as slow (at most 30000) |

## Linux and Android targets

| Variable | Effect |
| --- | --- |
| `LITH_LINUX_SYSROOT_X86_64`, `LITH_LINUX_SYSROOT_AARCH64` | glibc sysroots |
| `LITH_LINUX_MUSL_SYSROOT_X86_64`, `LITH_LINUX_MUSL_SYSROOT_AARCH64` | musl sysroots |
| `LITH_ANDROID_KEYSTORE` | Keystore that signs the APK. Without it a debug key of this machine is used |
| `LITH_ANDROID_KEYSTORE_PASSWORD` | Password of the keystore |
| `LITH_ANDROID_KEY_ALIAS` | Alias of the signing key |
| `LITH_ANDROID_KEY_PASSWORD` | Password of the key; the keystore password by default |

The Android SDK and the JDK are found through `ANDROID_HOME` (with the platforms `android-29` and `android-35`), `ANDROID_NDK_HOME` or `ANDROID_NDK_ROOT`, `ANDROID_BUILD_TOOLS`, `ANDROID_BUILD_TOOLS_VERSION`, `JAVAC` and `KEYTOOL`. Google has no NDK programs for Linux on arm64; there the clang of the toolchain links with the libraries of the NDK.

## Development and built programs

| Variable | Effect |
| --- | --- |
| `LITH_DEV_ENDPOINT`, `LITH_DEV_KEY` | Set by `lith dev` for the program it starts: where the driver listens, and the key of the session. A program on another device needs both. See [the development session](../getting-started.md#the-development-session) |
| `LITH_DEV_HOT=0` | Do not receive hot updates |
| `LITH_RECORD_PROFILE` | Recording profile of the inspector |
| `LITH_INSPECT_STATS=1` | Collect inspector statistics in the runtime |
| `LITH_GC` | Checks and reports of the garbage collector, a list ([below](#lith_gc)) |

## Lapis UI

| Variable | Effect |
| --- | --- |
| `LITH_UI_RENDERER` | `platform` or `reference` ([renderers](../lapis/architecture.md#renderers)) |
| `LITH_UI_SCALE` | 1 to 4. Values other than 1 need the Apple platform renderer |
| `LITH_UI_WINDOW` | `0`: render offscreen. `1`: open a window, as without the variable. `background`: on macOS open it behind the others, without activating the application; elsewhere as `1` |
| `LITH_UI_GPU` | `0`: CPU raster. `1`: fail instead of falling back |
| `LITH_UI_TEXT` | Text back end: `coretext` (Apple) or `harfrust` |
| `LITH_UI_A11Y` | `1`: keep the accessibility tree without a screen reader. `0`: no adapter for screen readers on Linux and Windows |
| `LITH_UI_MAX_FPS` | Frame rate limit on Apple platforms |
| `LITH_UI_DEBUG` | What a program reports about its interface, a list ([below](#lith_ui_debug)) |
| `LITH_LINUX_DISPLAY` | Force `x11` or `wayland` |
| `LITH_CLIPBOARD` | Clipboard back end on Linux: `x11`, `wayland` or `none` |
| `LAPIS_AV_LIB` | lapis-av media library file |

An invalid value of `LITH_UI_RENDERER`, `LITH_UI_SCALE`, `LITH_UI_WINDOW`, `LITH_UI_GPU` or `LITH_UI_TEXT` is an error, not a silent default.

### `LITH_UI_DEBUG`

| Word | Effect |
| --- | --- |
| `perf` | Print the cost of each frame |
| `backend` | Print the renderer, its scale and, on macOS, when a window is covered |
| `present`, `present=pixel` | macOS: print when each frame was shown; with `pixel` also the red of its middle pixel |
| `dump=<path>`, `dump-frame=N` | Write frame N of a window, 30 by default, as a PPM file |
| `a11y-dump=<path>` | Write the accessibility tree after each change |
| `layout-verify` | Compare incremental layout with a fresh one |
| `vk-validation` | Enable the Vulkan validation layer |
| `memory` | Print memory statistics when the compositor stops |
| `atspi` | Print AT-SPI errors |

### `LITH_GC`

For looking into a memory fault. Read once, when the program starts.

| Word | Effect |
| --- | --- |
| `stress` | Collect very often |
| `verify` | Check the heap at each collection |
| `verify-stack=N` | Every N steps, with guard pages, poisoning and a quarantine of freed blocks |
| `verify-candidates` | Check the objects that wait to be freed |
| `nofree` | Never free; separates use-after-free faults from others |
| `trace` | Report each collection and why it ran |
| `stats` | Print totals |
| `near-trap` | Break into a debugger when a stack word points next to an object |
| `pad=N` | Allocate N bytes at start to shift addresses |
