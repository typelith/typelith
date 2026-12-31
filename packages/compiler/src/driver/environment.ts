// The environment variables of `lith` and of the programs it builds.

type Get = (name: string) => string | undefined;

/** Those that a user can set, as docs/toolchain/environment.md lists them (check/config-and-env-sync compares). */
export const VARIABLES: readonly string[] = [
  "LITH_HOME", "LITH_DATA_DIR", "LITH_TOOLCHAIN", "LITH_REGISTRY", "LITH_CACHE_DIR", "LITH_CACHE_MAX_GB", "LITH_MAX_JOBS",
  "LITH_VERIFY", "LITH_TIMING", "LITH_TEST_SLOW_MS", "LITH_LLVM",
  "LITH_LINUX_SYSROOT_X86_64", "LITH_LINUX_SYSROOT_AARCH64", "LITH_LINUX_MUSL_SYSROOT_X86_64", "LITH_LINUX_MUSL_SYSROOT_AARCH64",
  "LITH_ANDROID_KEYSTORE", "LITH_ANDROID_KEYSTORE_PASSWORD", "LITH_ANDROID_KEY_ALIAS", "LITH_ANDROID_KEY_PASSWORD",
  "LITH_DEV_ENDPOINT", "LITH_DEV_KEY", "LITH_DEV_HOT", "LITH_RECORD_PROFILE", "LITH_INSPECT_STATS", "LITH_GC",
  "LITH_UI_RENDERER", "LITH_UI_SCALE", "LITH_UI_WINDOW", "LITH_UI_GPU", "LITH_UI_TEXT", "LITH_UI_A11Y", "LITH_UI_MAX_FPS", "LITH_UI_DEBUG",
  "LITH_LINUX_DISPLAY", "LITH_CLIPBOARD",
];

/** Names of earlier versions, which nothing reads any more, and what says the same now. */
const RENAMED: Readonly<Record<string, string>> = {
  LITH_GC_STRESS: "LITH_GC=stress", LITH_GC_VERIFY: "LITH_GC=verify", LITH_GC_VERIFY_STACK: "LITH_GC=verify-stack=N",
  LITH_GC_VERIFY_CANDIDATES: "LITH_GC=verify-candidates", LITH_GC_NEAR_TRAP: "LITH_GC=near-trap", LITH_GC_TRACE: "LITH_GC=trace",
  LITH_GC_STATS: "LITH_GC=stats", LITH_GC_PAD_BYTES: "LITH_GC=pad=N", LITH_NOFREE: "LITH_GC=nofree",
  LITH_UI_PERF: "LITH_UI_DEBUG=perf", LITH_UI_BACKEND_LOG: "LITH_UI_DEBUG=backend", LITH_UI_PRESENT_TRACE: "LITH_UI_DEBUG=present",
  LITH_UI_PRESENT_DUMP: "LITH_UI_DEBUG=dump=<path>", LITH_UI_PRESENT_DUMP_FRAME: "LITH_UI_DEBUG=dump-frame=N",
  LITH_UI_A11Y_DUMP: "LITH_UI_DEBUG=a11y-dump=<path>", LITH_UI_LAYOUT_VERIFY: "LITH_UI_DEBUG=layout-verify",
  LITH_UI_VK_VALIDATION: "LITH_UI_DEBUG=vk-validation", LITH_ATSPI_DEBUG: "LITH_UI_DEBUG=atspi",
  LITH_VERIFY_HIR: "LITH_VERIFY=hir", LITH_VERIFY_MIR: "LITH_VERIFY=mir", LITH_CACHE_VERIFY: "LITH_VERIFY=cache",
  LITH_BUILD_STATS: "LITH_TIMING=1", LITH_ATSPI: "LITH_UI_A11Y=0", LITH_UIA: "LITH_UI_A11Y=0", LITH_UI_BACKGROUND: "LITH_UI_WINDOW=background",
  LITH_LIBLLVM: "LITH_LLVM", LITH_LLVM_INCLUDE: "LITH_LLVM", LITH_LINUX_CLANG: "LITH_LLVM",
  LITH_ANDROID_JAR: "ANDROID_HOME", LITH_ANDROID_COMPILE_JAR: "ANDROID_HOME", LITH_ANDROID_HOST_DEX: "ANDROID_HOME",
  LITH_ANDROID_CLANG: "ANDROID_NDK_HOME", LITH_ANDROID_RESOURCE_DIR: "ANDROID_NDK_HOME", LITH_ANDROID_FIRMWARE: "LITH_HOME",
};

const VERIFY = ["hir", "mir", "cache"] as const;
const verifyWords = (get: Get): string[] => (get("LITH_VERIFY") ?? "").split(",");

export const verifies = (get: Get, what: typeof VERIFY[number]): boolean => verifyWords(get).includes(what);

/** One character is missing, too many or another one. */
function oneOff(a: string, b: string): boolean {
  const most = Math.min(a.length, b.length);
  let start = 0, end = 0;
  while (start < most && a[start] === b[start]) start++;
  while (end < most - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  return Math.max(a.length, b.length) - start - end === 1;
}

/** What to tell a user whose variables have no effect. A name that is not like one of ours may belong to a program or a script. */
export function environmentNotes(names: readonly string[], get: Get): string[] {
  const notes: string[] = [];
  for (const name of names) {
    const now = RENAMED[name] ?? (VARIABLES.includes(name) ? undefined : VARIABLES.find(known => oneOff(name, known)));
    if (now !== undefined) notes.push(`${name} has no effect; use ${now}`);
  }
  for (const word of verifyWords(get)) {
    if (word !== "" && !VERIFY.some(known => known === word)) notes.push(`LITH_VERIFY: unknown word "${word}"; it knows ${VERIFY.join(", ")}`);
  }
  return notes;
}
