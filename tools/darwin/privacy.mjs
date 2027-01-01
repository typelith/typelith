// A symbol can require an explanation. It cannot establish a purpose.
const mobile = ["aarch64-apple-ios", "aarch64-apple-ios-sim"];
const targets = [...mobile, "aarch64-apple-darwin"];
const approved = {
  FileTimestamp: { "C617.1": "app-container-files" },
  SystemBootTime: { "35F9.1": "elapsed-time" },
  DiskSpace: { "E174.1": "check-before-write" },
};
export const coreReasons = [
  { category: "FileTimestamp", reason: "C617.1", owner: "core", purpose: "app-container-files", targets },
  { category: "SystemBootTime", reason: "35F9.1", owner: "core", purpose: "elapsed-time", targets },
];
// What an archive offers and a program may leave out: `statfs` of node:fs. The declaration belongs to the program that has it (--reasons).
const offered = { category: "DiskSpace", reason: "E174.1", owner: "node:fs", purpose: "check-before-write", targets };
export const explainedIn = (file, uses) => file.endsWith(".a") ? [...uses, offered] : uses;

export function synthesize(target, uses) {
  if (!targets.includes(target)) throw Error("unsupported privacy target");
  const categories = new Map();
  for (const use of uses) {
    const { category, reason, owner, purpose } = use;
    if (!Array.isArray(use.targets) || !use.targets.length || use.targets.some(t => !targets.includes(t))
      || !Object.hasOwn(approved, category) || !Object.hasOwn(approved[category], reason)
      || approved[category][reason] !== purpose || typeof owner !== "string" || !owner.trim())
      throw Error("invalid required reason " + JSON.stringify(use));
    if (!use.targets.includes(target)) continue;
    if (!categories.has(category)) categories.set(category, new Set());
    categories.get(category).add(reason);
  }
  return {
    NSPrivacyTracking: false, NSPrivacyTrackingDomains: [], NSPrivacyCollectedDataTypes: [],
    NSPrivacyAccessedAPITypes: [...categories.keys()].sort().map(category => ({
      NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategory" + category,
      NSPrivacyAccessedAPITypeReasons: [...categories.get(category)].sort(),
    })),
  };
}

const protectedAPI = /^(?:_swift_|_\$s|_?__swift|_(?:OBJC_(?:META)?CLASS_\$_)?(?:AVCapture|AVAudio|AVMedia|CLLocation|CLBeacon|CBCentral|CBPeripheral|PHPhoto|PHAsset|CNContact|LAContext|EKEvent|HKHealth|CMMotion|CMAltimeter|UNUserNotification|ATTracking|ASIdentifier|SFSpeech|UIImagePicker|ABAddressBook|MPMediaLibrary|NEHotspot|CTTelephony))/;
const required = [
  [/^_(?:f?stat(?:64|at)?|lstat(?:64)?|getattrlist(?:bulk)?|fgetattrlist|NSFileModificationDate|NSURLContentModificationDateKey)(?:\$|$)/, "FileTimestamp"],
  [/^_(?:mach_absolute_time|mach_continuous_time)$/, "SystemBootTime"],
  [/^_(?:f?statfs(?:64)?|f?statvfs|getfsstat|NSFileSystemFreeSize|NSURLVolumeAvailableCapacityKey)(?:\$|$)/, "DiskSpace"],
];
/** The protected classes a program may import because a module it reaches declares the framework (lith-native.json). */
const frameworkClasses = {
  AVFoundation: /AVCapture|AVAudio|AVMedia/, CoreLocation: /CLLocation|CLBeacon/, CoreBluetooth: /CBCentral|CBPeripheral/,
  Photos: /PHPhoto|PHAsset/, Contacts: /CNContact/, LocalAuthentication: /LAContext/, EventKit: /EKEvent/, HealthKit: /HKHealth/,
  CoreMotion: /CMMotion|CMAltimeter/, UserNotifications: /UNUserNotification/, Speech: /SFSpeech/,
};

/** Throws for a linked library the program did not declare: a framework of `frameworkClasses`, or Swift without Swift modules. */
export function auditLibraries(otool, needs) {
  const refused = otool.split("\n").slice(1).filter(line => {
    const framework = /\/(\w+)\.framework\//.exec(line)?.[1];
    if (framework !== undefined && Object.hasOwn(frameworkClasses, framework)) return !(needs.frameworks ?? []).includes(framework);
    return /libswift/.test(line) && !needs.swiftSources?.length;
  });
  if (refused.length) throw Error("unauthorized linked dependency\n" + refused.join("\n"));
}

// The optional camera archive offers video capture. The final program still
// needs its own framework declaration, even if the archive passed inspection.
const cameraImports = new Set([
  "_AVCaptureDeviceTypeBuiltInWideAngleCamera", "_AVCaptureDeviceTypeContinuityCamera", "_AVCaptureDeviceTypeExternal",
  "_AVCaptureDeviceWasDisconnectedNotification", "_AVCaptureSessionRuntimeErrorNotification",
  "_AVCaptureSessionWasInterruptedNotification", "_AVMediaTypeVideo",
  "_OBJC_CLASS_$_AVCaptureDevice", "_OBJC_CLASS_$_AVCaptureDeviceDiscoverySession", "_OBJC_CLASS_$_AVCaptureDeviceInput",
  "_OBJC_CLASS_$_AVCaptureMetadataOutput", "_OBJC_CLASS_$_AVCapturePhotoOutput", "_OBJC_CLASS_$_AVCapturePhotoSettings",
  "_OBJC_CLASS_$_AVCaptureSession", "_OBJC_CLASS_$_AVCaptureVideoDataOutput",
]);

export function auditSymbols(output, target, uses, needs = {}, providers = []) {
  const camera = target === "aarch64-apple-darwin" && (needs.frameworks?.includes("AVFoundation")
    || (providers.length === 1 && providers[0] === "lith:native:camera"));
  const declared = (needs.frameworks ?? []).filter(f => Object.hasOwn(frameworkClasses, f)).map(f => frameworkClasses[f]);
  const swift = !!needs.swiftSources?.length;
  const allowed = symbol => (camera && cameraImports.has(symbol))
    || (swift && /^(?:_swift_|_\$s|_?__swift)/.test(symbol))
    || (/^_(?:OBJC_(?:META)?CLASS_\$_)/.test(symbol) && declared.some(classes => classes.test(symbol)));
  const explained = synthesize(target, uses).NSPrivacyAccessedAPITypes.map(v => v.NSPrivacyAccessedAPIType);
  const failures = new Set();
  for (const line of output.split("\n")) {
    const symbol = line.trim().split(/\s+/).at(-1);
    if ((protectedAPI.test(symbol) && !allowed(symbol)) || (mobile.includes(target) && /CFPreferences|NSUserDefaults/.test(symbol)))
      failures.add(symbol);
    for (const [pattern, category] of required)
      if (pattern.test(symbol) && !explained.includes("NSPrivacyAccessedAPICategory" + category))
        failures.add(symbol + " (" + category + ")");
  }
  if (failures.size) throw Error("unauthorized imports: " + [...failures].join(", "));
}

export function validateProfile(profile, mode, bundle, requested) {
  const ent = profile.Entitlements;
  const team = profile.TeamIdentifier[0];
  const id = (profile.ApplicationIdentifierPrefix?.[0] ?? team) + "." + bundle;
  const pattern = ent["application-identifier"];
  const allowed = (value, rule) => typeof rule === "string" && rule.endsWith("*")
    ? typeof value === "string" && value.startsWith(rule.slice(0, -1)) : value === rule;
  if (!["development", "ad-hoc", "distribution"].includes(mode)
    || !team || !allowed(id, pattern) || !(Date.parse(profile.ExpirationDate) > Date.now())
    || (mode === "development") !== (ent["get-task-allow"] === true)
    || (mode !== "distribution") !== !!profile.ProvisionedDevices?.length || profile.ProvisionsAllDevices)
    throw Error("provisioning profile does not match bundle or signing mode");
  for (const [key, value] of Object.entries(requested)) {
    const rule = ent[key];
    if (!(Array.isArray(rule) ? Array.isArray(value) && value.every(v => rule.some(r => allowed(v, r))) : allowed(value, rule)))
      throw Error("unauthorized entitlement " + key);
  }
  return { ...requested, "application-identifier": id, "com.apple.developer.team-identifier": team, "get-task-allow": mode === "development" };
}

/** The system kills a program that asks for one of these without saying why in its Info.plist. */
const usageKeys = { EventKit: "NSCalendarsFullAccessUsageDescription", Contacts: "NSContactsUsageDescription", CoreLocation: "NSLocationUsageDescription",
  CoreBluetooth: "NSBluetoothAlwaysUsageDescription" };
export function auditUsageStrings(info, needs) {
  const missing = (needs.frameworks ?? []).map(f => usageKeys[f]).filter(key => key !== undefined && !info[key]);
  if (missing.length) throw Error("Info.plist needs " + missing.join(", "));
}
