# Environment variables

The variables that a user of the toolchain, or of a program built with it, can set. Variables that the repository's own scripts and tests use are described next to those scripts.

## Toolchain and cache

| Variable | Effect |
| --- | --- |
| `LITH_HOME` | Toolchain prefix: libraries and archives are taken from it |
| `LITH_DATA_DIR` | Where toolchains are installed; `~/.lith` by default |
| `LITH_TOOLCHAIN` | Set by a `lith` that started another version: the version it chose |
| `LITH_REGISTRY` | OCI registry that toolchains are downloaded from, instead of the configured one or `ghcr.io/typelith/toolchain` |
| `LITH_CACHE_DIR` | Compile cache directory |
| `LITH_CACHE_MAX_GB` | Size limit of the compile cache |
| `LITH_CACHE_VERIFY=1` | Check cache hits again |
| `LITH_VERIFY_HIR=1`, `LITH_VERIFY_MIR=1` | Run the HIR or MIR verifiers |
| `LITH_TIMING=1` | Print the time of each phase |
| `LITH_MAX_JOBS` | Number of parallel compile jobs |
| `LITH_TEST_SLOW_MS` | `lith test`: after how many milliseconds a test is reported as slow (at most 30000) |

## Host tools and cross builds

| Variable | Effect |
| --- | --- |
| `LITH_LLVM` | LLVM `bin` directory |
| `LITH_LIBLLVM` | libLLVM to load |
| `LITH_LLVM_INCLUDE` | LLVM headers, for building the remote shim |
| `LITH_BOOTSTRAP` | Previous generation that builds the compiler: a toolchain prefix or an offline bundle. Without it the one that `tools/build/bootstrap.json` names is fetched ([self-hosting](self-hosting.md)) |
| `LITH_TSRS_REPO` | Repository from which `tsrs/prepare.sh` fetches the pinned type checker ([compiler](../architecture/compiler.md#front-end)) |
| `LITH_LINUX_CLANG` | clang for Linux targets |
| `LITH_LINUX_SYSROOT_<ARCH>`, `LITH_LINUX_MUSL_SYSROOT_<ARCH>` | glibc and musl sysroots; `<ARCH>` is `X86_64` or `AARCH64` |

## Android builds and signing

The SDK and the JDK are found through `ANDROID_HOME`, `ANDROID_NDK_HOME` or `ANDROID_NDK_ROOT`, `ANDROID_BUILD_TOOLS`, `ANDROID_BUILD_TOOLS_VERSION`, `JAVAC` and `KEYTOOL`.

| Variable | Effect |
| --- | --- |
| `LITH_ANDROID_KEYSTORE` | Keystore that signs the APK. Without it a debug key of this machine is used |
| `LITH_ANDROID_KEYSTORE_PASSWORD` | Password of the keystore |
| `LITH_ANDROID_KEY_ALIAS` | Alias of the signing key |
| `LITH_ANDROID_KEY_PASSWORD` | Password of the key; the keystore password by default |
| `LITH_ANDROID_CLANG` | Linker in place of the NDK clang |
| `LITH_ANDROID_RESOURCE_DIR` | clang resource directory |
| `LITH_ANDROID_JAR` | `android.jar` (API 29) that abstract callbacks are generated against |
| `LITH_ANDROID_COMPILE_JAR` | `android.jar` that an APK is compiled against |
| `LITH_ANDROID_FIRMWARE` | Android firmware directory |
| `LITH_ANDROID_HOST_DEX` | Host dex for weaving abstract callbacks |

## Development and built programs

| Variable | Effect |
| --- | --- |
| `LITH_DEV_HOT=0` | Do not receive hot updates. See [the development session](../getting-started.md#the-development-session) |
| `LITH_RECORD_PROFILE` | Recording profile of the inspector |
| `LITH_INSPECT=1` | Build time: compile the inspector into the runtime ([custom archives](native-toolchain.md)) |
| `LITH_INSPECT_STATS=1` | Collect inspector statistics in the runtime |

## Lapis UI

The rendering variables are listed in [Lapis architecture](../lapis/architecture.md). In addition:

| Variable | Effect |
| --- | --- |
| `LITH_UI_MAX_FPS` | Frame rate limit on Apple platforms |
| `LITH_UI_BACKGROUND=1` | macOS: open windows behind others, without activating the app |
| `LITH_LINUX_DISPLAY` | Force `x11` or `wayland` |
| `LITH_CLIPBOARD` | Clipboard back end: `x11`, `wayland` or `none` |
| `LITH_ATSPI=0` | No Linux accessibility adapter |
| `LITH_UIA=0` | No Windows UI Automation |
| `LAPIS_AV_LIB` | lapis-av media library file |

## Diagnostics

Every build reads these. The garbage collector switches are listed below.

| Variable | Effect |
| --- | --- |
| `LITH_UI_PERF=1` | Print the cost of each frame |
| `LITH_UI_PRESENT_TRACE` | macOS: print presentation times |
| `LITH_UI_PRESENT_DUMP_FRAME` | Frame that `LITH_UI_PRESENT_DUMP` writes; 30 by default |
| `LITH_UI_LAYOUT_VERIFY=1` | Compare incremental layout with a fresh one |
| `LITH_UI_VK_VALIDATION=1` | Enable the Vulkan validation layer |
| `LITH_ATSPI_DEBUG` | Print AT-SPI errors |

## Garbage collector checks

For looking into a memory fault. Set them before the program starts.

| Variable | Effect |
| --- | --- |
| `LITH_GC_STRESS=1` | Collect very often |
| `LITH_GC_VERIFY=1` | Check the heap at each collection |
| `LITH_GC_VERIFY_STACK=N` | Every N steps, with guard pages, poisoning and a quarantine of freed blocks |
| `LITH_GC_VERIFY_CANDIDATES=1` | Check the objects that wait to be freed |
| `LITH_NOFREE=1` | Never free; separates use-after-free faults from others |
| `LITH_GC_TRACE=1` | Report each collection and why it ran |
| `LITH_GC_STATS` | Print totals |
| `LITH_GC_NEAR_TRAP=1` | Break into a debugger when a stack word points next to an object |
| `LITH_GC_PAD_BYTES=N` | Allocate padding at start to shift addresses |
