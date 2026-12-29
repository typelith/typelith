// `lith bindgen winmd` probes: hand-written descriptions of Windows SDK subsets, written into `.winmd` images
// by winmd-writer.mjs. Modelled on Windows.UI.Notifications (toasts: factory activation, statics with [Overload], events,
// IReference<DateTime>) and Windows.Storage(.Pickers) (FileOpenPicker: version activation, IVector<String> property,
// IAsyncOperation<StorageFile>, IAsyncOperation<IVectorView<StorageFile>>, IAsyncAction, a [Flags] enum, required
// interfaces). Not the SDK's metadata: member lists are subsets, and FileOpenPicker is marked [Threading(STA)] to exercise
// the STA projection. The interface IIDs of the foundation generics and of IStorageFile are the published ones (the
// pinterface test depends on them); the others are taken from the SDK headers where known and are not load-bearing.

const F = "Windows.Foundation";
const C = "Windows.Foundation.Collections";
const N = "Windows.UI.Notifications";
const S = "Windows.Storage";
const P = "Windows.Storage.Pickers";
const X = "Windows.Data.Xml.Dom";

const get = (name, ret) => ({ name: `get_${name}`, ret, special: true });
const put = (name, type) => ({ name: `put_${name}`, params: [["value", type]], special: true });
const asyncOp = (t) => ({ gen: `${F}.IAsyncOperation\`1`, args: [t] });

/** Windows.Foundation(.Collections): the generic interfaces and delegates the projection maps. */
export const FOUNDATION = [
  { kind: "struct", ns: F, name: "EventRegistrationToken", fields: [["Value", "i64"]] },
  { kind: "struct", ns: F, name: "DateTime", fields: [["UniversalTime", "i64"]] },
  { kind: "interface", ns: F, name: "IAsyncAction", guid: "{5a648006-843a-4da9-865b-9d26e5dfad7b}", methods: [{ name: "GetResults" }] },
  { kind: "interface", ns: F, name: "IAsyncOperation`1", generics: ["TResult"], guid: "{9fc2b0bb-e446-44e2-aa61-9cab8f636af2}",
    methods: [{ name: "GetResults", ret: { var: 0 } }] },
  { kind: "delegate", ns: F, name: "AsyncOperationCompletedHandler`1", generics: ["TResult"], guid: "{fcdcf02c-e5d8-4478-915a-4d90b74b83a5}",
    methods: [{ name: "Invoke", params: [["asyncInfo", { gen: `${F}.IAsyncOperation\`1`, args: [{ var: 0 }] }], ["asyncStatus", "i32"]] }] },
  { kind: "interface", ns: F, name: "IReference`1", generics: ["T"], guid: "{61c17706-2d65-11e0-9ae8-d48564015472}", methods: [get("Value", { var: 0 })] },
  { kind: "delegate", ns: F, name: "TypedEventHandler`2", generics: ["TSender", "TResult"], guid: "{9de1c534-6ae1-11e0-84e1-18a905bcc53f}",
    methods: [{ name: "Invoke", params: [["sender", { var: 0 }], ["args", { var: 1 }]] }] },
  { kind: "interface", ns: F, name: "IClosable", guid: "{30d5a829-7fa4-4026-83bb-d75bae4ea99e}", methods: [{ name: "Close" }] },
  { kind: "interface", ns: C, name: "IIterable`1", generics: ["T"], guid: "{faa585ea-6214-4217-afda-7f46de5869b3}", methods: [{ name: "First", ret: "object" }] },
  { kind: "interface", ns: C, name: "IVectorView`1", generics: ["T"], guid: "{bbe1fa4c-b0e3-4583-baef-1f1b2e483e56}",
    methods: [{ name: "GetAt", params: [["index", "u32"]], ret: { var: 0 } }, get("Size", "u32")] },
  { kind: "interface", ns: C, name: "IVector`1", generics: ["T"], guid: "{913337e9-11a1-4345-a3a2-4e7f956e222d}",
    methods: [{ name: "GetAt", params: [["index", "u32"]], ret: { var: 0 } }, get("Size", "u32")] },
  { kind: "interface", ns: C, name: "IMap`2", generics: ["K", "V"], guid: "{3c2925fe-8519-45c1-aa79-197b6718c1c1}", methods: [get("Size", "u32")] },
];

const xmlDocument = [
  { kind: "interface", ns: X, name: "IXmlDocument", guid: "{f7f3a506-1e87-42d6-bcfb-b8c809fa5494}", attrs: [["ExclusiveTo", `${X}.XmlDocument`]],
    methods: [get("DocumentUri", "string")] },
  { kind: "interface", ns: X, name: "IXmlDocumentIO", guid: "{6cd0e74e-ee65-4489-9ebf-ca43e87ba637}", attrs: [["ExclusiveTo", `${X}.XmlDocument`]],
    methods: [{ name: "LoadXml", params: [["xml", "string"]] }] },
  { kind: "class", ns: X, name: "XmlDocument", attrs: [["Activatable", 1], ["Threading", 3]],
    interfaces: [{ type: `${X}.IXmlDocument`, default: true }, { type: `${X}.IXmlDocumentIO` }] },
];

export const NOTIFICATIONS = {
  module: "Windows.UI.Notifications.winmd",
  types: [...FOUNDATION, ...xmlDocument,
    { kind: "enum", ns: N, name: "ToastDismissalReason", members: [["UserCanceled", 0], ["ApplicationHidden", 1], ["TimedOut", 2]] },
    { kind: "enum", ns: N, name: "NotificationSetting", members: [["Enabled", 0], ["DisabledForApplication", 1], ["DisabledForUser", 2], ["DisabledByGroupPolicy", 3], ["DisabledByManifest", 4]] },
    { kind: "enum", ns: N, name: "ToastTemplateType", members: [["ToastImageAndText01", 0], ["ToastImageAndText02", 1], ["ToastText01", 4], ["ToastText02", 5]] },
    { kind: "interface", ns: N, name: "IToastDismissedEventArgs", guid: "{3f89d935-d9cb-4538-a0f0-ffe7659938f8}", methods: [get("Reason", { val: `${N}.ToastDismissalReason` })] },
    { kind: "class", ns: N, name: "ToastDismissedEventArgs", interfaces: [{ type: `${N}.IToastDismissedEventArgs`, default: true }] },
    { kind: "interface", ns: N, name: "IToastNotification", guid: "{997e2675-059e-4e60-8b06-1760917c8b80}", methods: [
      get("Content", `${X}.XmlDocument`),
      put("ExpirationTime", { gen: `${F}.IReference\`1`, args: [{ val: `${F}.DateTime` }] }),
      get("ExpirationTime", { gen: `${F}.IReference\`1`, args: [{ val: `${F}.DateTime` }] }),
      { name: "add_Dismissed", special: true, ret: { val: `${F}.EventRegistrationToken` },
        params: [["handler", { gen: `${F}.TypedEventHandler\`2`, args: [`${N}.ToastNotification`, `${N}.ToastDismissedEventArgs`] }]] },
      { name: "remove_Dismissed", special: true, params: [["token", { val: `${F}.EventRegistrationToken` }]] },
      { name: "add_Activated", special: true, ret: { val: `${F}.EventRegistrationToken` },
        params: [["handler", { gen: `${F}.TypedEventHandler\`2`, args: [`${N}.ToastNotification`, "object"] }]] },
      { name: "remove_Activated", special: true, params: [["token", { val: `${F}.EventRegistrationToken` }]] },
    ] },
    { kind: "interface", ns: N, name: "IToastNotification2", guid: "{9dfb9fd1-143a-490e-90bf-b9fba7132de7}", methods: [put("Tag", "string"), get("Tag", "string")] },
    { kind: "interface", ns: N, name: "IToastNotificationFactory", guid: "{04124b20-82c6-4229-b109-fd9ed4662b53}",
      methods: [{ name: "CreateToastNotification", params: [["content", `${X}.XmlDocument`]], ret: `${N}.ToastNotification` }] },
    { kind: "class", ns: N, name: "ToastNotification", attrs: [["Activatable", `${N}.IToastNotificationFactory`, 1], ["Threading", 3]],
      interfaces: [{ type: `${N}.IToastNotification`, default: true }, { type: `${N}.IToastNotification2` }] },
    { kind: "interface", ns: N, name: "IToastNotifier", guid: "{75927b93-03f3-41ec-91d3-6e5bac1b38e7}", methods: [
      { name: "Show", params: [["notification", `${N}.ToastNotification`]] },
      { name: "Hide", params: [["notification", `${N}.ToastNotification`]] },
      get("Setting", { val: `${N}.NotificationSetting` }),
    ] },
    { kind: "class", ns: N, name: "ToastNotifier", interfaces: [{ type: `${N}.IToastNotifier`, default: true }] },
    { kind: "interface", ns: N, name: "IToastNotificationManagerStatics", guid: "{50ac103f-d235-4598-bbef-98fe4d1a3ad4}", methods: [
      { name: "CreateToastNotifier", ret: `${N}.ToastNotifier` },
      { name: "CreateToastNotifier", params: [["applicationId", "string"]], ret: `${N}.ToastNotifier`, attrs: [["Overload", "CreateToastNotifierWithId"]] },
      { name: "GetTemplateContent", params: [["type", { val: `${N}.ToastTemplateType` }]], ret: `${X}.XmlDocument` },
    ] },
    { kind: "class", ns: N, name: "ToastNotificationManager", attrs: [["Static", `${N}.IToastNotificationManagerStatics`, 1]] },
  ],
};

export const STORAGE = {
  module: "Windows.Storage.winmd",
  types: [...FOUNDATION,
    { kind: "enum", ns: S, name: "FileAttributes", flags: true, attrs: [["Flags"]],
      members: [["Normal", 0], ["ReadOnly", 1], ["Directory", 16], ["Archive", 32], ["Temporary", 256], ["LocallyIncomplete", 512]] },
    { kind: "interface", ns: S, name: "IStorageItem", guid: "{4207a996-ca2f-42f7-bde8-8b10457a7f30}", methods: [
      get("Name", "string"), get("Path", "string"), get("Attributes", { val: `${S}.FileAttributes` }), get("DateCreated", { val: `${F}.DateTime` }),
      { name: "DeleteAsync", ret: `${F}.IAsyncAction` },
    ] },
    { kind: "interface", ns: S, name: "IStorageFile", guid: "{fa3f6186-4214-428c-a64c-14c9ac7315ea}", interfaces: [{ type: `${S}.IStorageItem` }],
      methods: [get("FileType", "string"), get("ContentType", "string")] },
    { kind: "interface", ns: S, name: "IStorageFileStatics", guid: "{5984c710-daf2-43c8-8bb4-a4d3eacfd03f}",
      methods: [{ name: "GetFileFromPathAsync", params: [["path", "string"]], ret: asyncOp(`${S}.StorageFile`) }] },
    { kind: "class", ns: S, name: "StorageFile", attrs: [["Static", `${S}.IStorageFileStatics`, 1], ["Threading", 3]],
      interfaces: [{ type: `${S}.IStorageFile`, default: true }, { type: `${S}.IStorageItem` }] },
    { kind: "enum", ns: P, name: "PickerViewMode", members: [["List", 0], ["Thumbnail", 1]] },
    { kind: "enum", ns: P, name: "PickerLocationId", members: [["DocumentsLibrary", 0], ["ComputerFolder", 1], ["Desktop", 2], ["Downloads", 3], ["Unspecified", 999]] },
    { kind: "interface", ns: P, name: "IFileOpenPicker", guid: "{2ca8278a-12c5-4c5f-8977-94547793c241}", methods: [
      get("ViewMode", { val: `${P}.PickerViewMode` }), put("ViewMode", { val: `${P}.PickerViewMode` }),
      get("SuggestedStartLocation", { val: `${P}.PickerLocationId` }), put("SuggestedStartLocation", { val: `${P}.PickerLocationId` }),
      get("CommitButtonText", "string"), put("CommitButtonText", "string"),
      get("FileTypeFilter", { gen: `${C}.IVector\`1`, args: ["string"] }),
      { name: "PickSingleFileAsync", ret: asyncOp(`${S}.StorageFile`) },
      { name: "PickMultipleFilesAsync", ret: asyncOp({ gen: `${C}.IVectorView\`1`, args: [`${S}.StorageFile`] }) },
    ] },
    { kind: "class", ns: P, name: "FileOpenPicker", attrs: [["Activatable", 1], ["Threading", 1]],
      interfaces: [{ type: `${P}.IFileOpenPicker`, default: true }] },
  ],
};

/** What the projection refuses, with the reasons (synthetic, namespace Lith.Fixture). */
export const ODD = {
  module: "Lith.Fixture.winmd",
  wide: true,
  types: [...FOUNDATION,
    { kind: "delegate", ns: "Lith.Fixture", name: "Answer", guid: "{00000001-0000-0000-0000-000000000001}", methods: [{ name: "Invoke", params: [["x", "i32"]], ret: "i32" }] },
    { kind: "delegate", ns: "Lith.Fixture", name: "Moved", guid: "{00000003-0000-0000-0000-000000000003}", methods: [{ name: "Invoke", params: [["x", "f64"], ["y", "f64"]] }] },
    { kind: "struct", ns: "Lith.Fixture", name: "Point", fields: [["X", "f32"], ["Y", "f32"], ["Flag", "bool"], ["Id", "i64"], ["Name", "string"]] },
    { kind: "interface", ns: "Lith.Fixture", name: "IOdd", guid: "{00000002-0000-0000-0000-000000000002}", methods: [
      { name: "TryGet", params: [["key", "string"], ["value", { byref: "string" }, "out"]], ret: "bool" },
      { name: "Ask", params: [["answer", "Lith.Fixture.Answer"]] },
      { name: "Watch", params: [["handler", "Lith.Fixture.Moved"]] },
      { name: "Fill", params: [["items", { byref: { sz: "i32" } }, "out"]] },
      { name: "Box", params: [["value", "object"]] },
      { name: "Map", ret: { gen: `${C}.IMap\`2`, args: [{ val: "Lith.Fixture.Point" }, "string"] } },
      { name: "Sum", params: [["values", { sz: "i32" }]], ret: "i64" },
      { name: "Origin", ret: { val: "Lith.Fixture.Point" } },
      { name: "Close" },
      { name: "Elsewhere", ret: "Lith.Elsewhere.Thing" },
      { name: "Join", params: [["items", { gen: `${C}.IIterable\`1`, args: ["string"] }]], ret: "string" },
    ] },
    { kind: "interface", ns: "Lith.Fixture", name: "IStringBagFactory", guid: "{00000004-0000-0000-0000-000000000004}",
      methods: [{ name: "Create", params: [["capacity", "u32"]], ret: "Lith.Fixture.StringBag" }] },
    { kind: "class", ns: "Lith.Fixture", name: "StringBag", attrs: [["Activatable", 1], ["Activatable", "Lith.Fixture.IStringBagFactory", 1]],
      interfaces: [{ type: "Lith.Fixture.IOdd", default: true }, { type: { gen: `${C}.IIterable\`1`, args: ["string"] } }] },
  ],
};

// ---- Win32Metadata ---------------------------------------------------------------------------------------
// A subset of Windows.Win32.winmd (microsoft/win32metadata) for the standard-COM projection: the Common Item Dialog and
// the taskbar list. Shaped as that metadata lays them out — classic COM interfaces without the WindowsRuntime flag,
// deriving from IUnknown by InterfaceImpl, HRESULT returns, [Out] pointer parameters with [ComOutPtr], [Const] PCWSTR,
// [NativeArrayInfo(CountParamIndex)], [NativeTypedef] HRESULT / BOOL / PWSTR / PCWSTR / HWND / HICON, CLSIDs as members-less
// classes with a [Guid], [Flags] enums, [SupportedOSPlatform]. Member lists are in vtable order and complete for the
// interfaces below (the slots are load-bearing); the IIDs and CLSIDs are the published ones of the Windows SDK header
// um/ShObjIdl_core.h (10.0.22621: IModalWindow, IShellItem, IShellItemArray, IFileDialog, IFileOpenDialog,
// IFileSaveDialog, IFileDialogEvents, ITaskbarList / 2 / 3, CLSID_FileOpenDialog / FileSaveDialog / TaskbarList) and
// um/Unknwn.h (IUnknown). Types the members name but this subset leaves out (IBindCtx, IPropertyStore, IShellItemFilter,
// IEnumShellItems, THUMBBUTTON, HIMAGELIST, …) exercise the "metadata not given" refusal.
const WF = "Windows.Win32.Foundation";
const WC = "Windows.Win32.System.Com";
const WS = "Windows.Win32.UI.Shell";
const WM = "Windows.Win32.UI.WindowsAndMessaging";
const HR = { val: `${WF}.HRESULT` };
const PCWSTR = [{ val: `${WF}.PCWSTR` }, "in", [["Const"]]];
const pcwstr = (name) => [name, ...PCWSTR];
const hwnd = (name) => [name, { val: `${WF}.HWND` }];
const outPtr = (name, iface) => [name, { ptr: iface }, "out", [["ComOutPtr"]]];
const out = (name, t) => [name, { ptr: t }, "out"];
const com = (name, guid, base, methods, attrs) => ({ kind: "interface", win32: true, ns: WS, name, guid, interfaces: [{ type: base }], attrs, methods });
const m = (name, ...params) => ({ name, params, ret: HR });
const iidIs = (name) => [[`${name}`, { ptr: { ptr: "void" } }, "out", [["ComOutPtr"]]]];
const vista = [["SupportedOSPlatform", "windows6.0.6000"]];

export const WIN32_SHELL = {
  module: "Windows.Win32.winmd",
  types: [
    { kind: "struct", win32: true, ns: WF, name: "HRESULT", attrs: [["NativeTypedef"]], fields: [["Value", "i32"]] },
    { kind: "struct", win32: true, ns: WF, name: "BOOL", attrs: [["NativeTypedef"]], fields: [["Value", "i32"]] },
    { kind: "struct", win32: true, ns: WF, name: "PWSTR", attrs: [["NativeTypedef"]], fields: [["Value", { ptr: "char16" }]] },
    { kind: "struct", win32: true, ns: WF, name: "PCWSTR", attrs: [["NativeTypedef"]], fields: [["Value", { ptr: "char16" }]] },
    { kind: "struct", win32: true, ns: WF, name: "HWND", attrs: [["NativeTypedef"]], fields: [["Value", { ptr: "void" }]] },
    { kind: "struct", win32: true, ns: WM, name: "HICON", attrs: [["NativeTypedef"]], fields: [["Value", "nint"]] },
    { kind: "struct", win32: true, ns: WF, name: "RECT", fields: [["left", "i32"], ["top", "i32"], ["right", "i32"], ["bottom", "i32"]] },
    { kind: "interface", win32: true, ns: WC, name: "IUnknown", guid: "{00000000-0000-0000-c000-000000000046}", methods: [
      m("QueryInterface", ["riid", { ptr: { val: "System.Guid" } }, "in", [["Const"]]], ...iidIs("ppvObject")),
      { name: "AddRef", ret: "u32" }, { name: "Release", ret: "u32" },
    ] },
    { kind: "struct", win32: true, ns: `${WS}.Common`, name: "COMDLG_FILTERSPEC", fields: [["pszName", { val: `${WF}.PCWSTR` }], ["pszSpec", { val: `${WF}.PCWSTR` }]] },
    { kind: "enum", win32: true, ns: WS, name: "FILEOPENDIALOGOPTIONS", flags: true, attrs: [["Flags"]], members: [
      ["FOS_OVERWRITEPROMPT", 0x2], ["FOS_STRICTFILETYPES", 0x4], ["FOS_NOCHANGEDIR", 0x8], ["FOS_PICKFOLDERS", 0x20], ["FOS_FORCEFILESYSTEM", 0x40],
      ["FOS_ALLNONSTORAGEITEMS", 0x80], ["FOS_NOVALIDATE", 0x100], ["FOS_ALLOWMULTISELECT", 0x200], ["FOS_PATHMUSTEXIST", 0x800],
      ["FOS_FILEMUSTEXIST", 0x1000], ["FOS_CREATEPROMPT", 0x2000], ["FOS_SHAREAWARE", 0x4000], ["FOS_NOREADONLYRETURN", 0x8000],
      ["FOS_NOTESTFILECREATE", 0x10000], ["FOS_HIDEMRUPLACES", 0x20000], ["FOS_HIDEPINNEDPLACES", 0x40000], ["FOS_NODEREFERENCELINKS", 0x100000],
      ["FOS_OKBUTTONNEEDSINTERACTION", 0x200000], ["FOS_DONTADDTORECENT", 0x2000000], ["FOS_FORCESHOWHIDDEN", 0x10000000],
      ["FOS_DEFAULTNOMINIMODE", 0x20000000], ["FOS_FORCEPREVIEWPANEON", 0x40000000], ["FOS_SUPPORTSTREAMABLEITEMS", 0x80000000]] },
    { kind: "enum", win32: true, ns: WS, name: "SIGDN", members: [
      ["SIGDN_NORMALDISPLAY", 0], ["SIGDN_PARENTRELATIVEPARSING", 0x80018001], ["SIGDN_DESKTOPABSOLUTEPARSING", 0x80028000],
      ["SIGDN_PARENTRELATIVEEDITING", 0x80031001], ["SIGDN_DESKTOPABSOLUTEEDITING", 0x8004c000], ["SIGDN_FILESYSPATH", 0x80058000],
      ["SIGDN_URL", 0x80068000], ["SIGDN_PARENTRELATIVEFORADDRESSBAR", 0x8007c001], ["SIGDN_PARENTRELATIVE", 0x80080001],
      ["SIGDN_PARENTRELATIVEFORUI", 0x80094001]] },
    { kind: "enum", win32: true, ns: WS, name: "FDAP", members: [["FDAP_BOTTOM", 0], ["FDAP_TOP", 1]] },
    { kind: "enum", win32: true, ns: WS, name: "SIATTRIBFLAGS", members: [["SIATTRIBFLAGS_AND", 1], ["SIATTRIBFLAGS_OR", 2], ["SIATTRIBFLAGS_APPCOMPAT", 3],
      ["SIATTRIBFLAGS_MASK", 3], ["SIATTRIBFLAGS_ALLITEMS", 0x4000]] },
    { kind: "enum", win32: true, ns: WS, name: "TBPFLAG", attrs: [["Flags"]], members: [["TBPF_NOPROGRESS", 0], ["TBPF_INDETERMINATE", 1],
      ["TBPF_NORMAL", 2], ["TBPF_ERROR", 4], ["TBPF_PAUSED", 8]] },
    com("IModalWindow", "{b4db1657-70d7-485e-8e3e-6fcb5a5c1802}", `${WC}.IUnknown`, [m("Show", [...hwnd("hwndOwner"), "opt"])]),
    com("IShellItem", "{43826d1e-e718-42ee-bc55-a1e261c37bfe}", `${WC}.IUnknown`, [
      m("BindToHandler", ["pbc", `${WC}.IBindCtx`, "opt"], ["bhid", { ptr: { val: "System.Guid" } }, "in", [["Const"]]],
        ["riid", { ptr: { val: "System.Guid" } }, "in", [["Const"]]], ...iidIs("ppv")),
      m("GetParent", outPtr("ppsi", `${WS}.IShellItem`)),
      m("GetDisplayName", ["sigdnName", { val: `${WS}.SIGDN` }], out("ppszName", { val: `${WF}.PWSTR` })),
      m("GetAttributes", ["sfgaoMask", "u32"], out("psfgaoAttribs", "u32")),
      m("Compare", ["psi", `${WS}.IShellItem`], ["hint", "u32"], out("piOrder", "i32")),
    ], vista),
    com("IShellItemArray", "{b63ea76d-1f85-456f-a19c-48159efa858b}", `${WC}.IUnknown`, [
      m("BindToHandler", ["pbc", `${WC}.IBindCtx`, "opt"], ["bhid", { ptr: { val: "System.Guid" } }, "in", [["Const"]]],
        ["riid", { ptr: { val: "System.Guid" } }, "in", [["Const"]]], ...iidIs("ppvOut")),
      m("GetPropertyStore", ["flags", "i32"], ["riid", { ptr: { val: "System.Guid" } }, "in", [["Const"]]], ...iidIs("ppv")),
      m("GetPropertyDescriptionList", ["keyType", { ptr: { val: "Windows.Win32.UI.Shell.PropertiesSystem.PROPERTYKEY" } }, "in", [["Const"]]],
        ["riid", { ptr: { val: "System.Guid" } }, "in", [["Const"]]], ...iidIs("ppv")),
      m("GetAttributes", ["AttribFlags", { val: `${WS}.SIATTRIBFLAGS` }], ["sfgaoMask", "u32"], out("psfgaoAttribs", "u32")),
      m("GetCount", out("pdwNumItems", "u32")),
      m("GetItemAt", ["dwIndex", "u32"], outPtr("ppsi", `${WS}.IShellItem`)),
      m("EnumItems", outPtr("ppenumShellItems", `${WS}.IEnumShellItems`)),
    ], vista),
    com("IFileDialogEvents", "{973510db-7d7f-452b-8975-74a85828d354}", `${WC}.IUnknown`, [
      m("OnFileOk", ["pfd", `${WS}.IFileDialog`]), m("OnFolderChanging", ["pfd", `${WS}.IFileDialog`], ["psiFolder", `${WS}.IShellItem`]),
    ], vista),
    com("IFileDialog", "{42f85136-db7e-439c-85f1-e4075d135fc8}", `${WS}.IModalWindow`, [
      m("SetFileTypes", ["cFileTypes", "u32"], ["rgFilterSpec", { ptr: { val: `${WS}.Common.COMDLG_FILTERSPEC` } }, "in", [["Const"], ["NativeArrayInfo", 0]]]),
      m("SetFileTypeIndex", ["iFileType", "u32"]),
      m("GetFileTypeIndex", out("piFileType", "u32")),
      m("Advise", ["pfde", `${WS}.IFileDialogEvents`], out("pdwCookie", "u32")),
      m("Unadvise", ["dwCookie", "u32"]),
      m("SetOptions", ["fos", { val: `${WS}.FILEOPENDIALOGOPTIONS` }]),
      m("GetOptions", out("pfos", { val: `${WS}.FILEOPENDIALOGOPTIONS` })),
      m("SetDefaultFolder", ["psi", `${WS}.IShellItem`]),
      m("SetFolder", ["psi", `${WS}.IShellItem`]),
      m("GetFolder", outPtr("ppsi", `${WS}.IShellItem`)),
      m("GetCurrentSelection", outPtr("ppsi", `${WS}.IShellItem`)),
      m("SetFileName", pcwstr("pszName")),
      m("GetFileName", out("pszName", { val: `${WF}.PWSTR` })),
      m("SetTitle", pcwstr("pszTitle")),
      m("SetOkButtonLabel", pcwstr("pszText")),
      m("SetFileNameLabel", pcwstr("pszLabel")),
      m("GetResult", outPtr("ppsi", `${WS}.IShellItem`)),
      m("AddPlace", ["psi", `${WS}.IShellItem`], ["fdap", { val: `${WS}.FDAP` }]),
      m("SetDefaultExtension", pcwstr("pszDefaultExtension")),
      m("Close", ["hr", HR]),
      m("SetClientGuid", ["guid", { ptr: { val: "System.Guid" } }, "in", [["Const"]]]),
      m("ClearClientData"),
      m("SetFilter", ["pFilter", `${WS}.IShellItemFilter`]),
    ], vista),
    com("IFileOpenDialog", "{d57c7288-d4ad-4768-be02-9d969532d960}", `${WS}.IFileDialog`, [
      m("GetResults", outPtr("ppenum", `${WS}.IShellItemArray`)),
      m("GetSelectedItems", outPtr("ppsai", `${WS}.IShellItemArray`)),
    ], vista),
    com("IFileSaveDialog", "{84bccd23-5fde-4cdb-aea4-af64b83d78ab}", `${WS}.IFileDialog`, [
      m("SetSaveAsItem", ["psi", `${WS}.IShellItem`]),
      m("SetProperties", ["pStore", "Windows.Win32.UI.Shell.PropertiesSystem.IPropertyStore"]),
      m("SetCollectedProperties", ["pList", "Windows.Win32.UI.Shell.PropertiesSystem.IPropertyDescriptionList"], ["fAppendDefault", { val: `${WF}.BOOL` }]),
      m("GetProperties", outPtr("ppStore", "Windows.Win32.UI.Shell.PropertiesSystem.IPropertyStore")),
      m("ApplyProperties", ["psi", `${WS}.IShellItem`], ["pStore", "Windows.Win32.UI.Shell.PropertiesSystem.IPropertyStore"], hwnd("hwnd"),
        ["pSink", `${WS}.IFileOperationProgressSink`]),
    ], vista),
    com("ITaskbarList", "{56fdf342-fd6d-11d0-958a-006097c9a090}", `${WC}.IUnknown`, [
      m("HrInit"), m("AddTab", hwnd("hwnd")), m("DeleteTab", hwnd("hwnd")), m("ActivateTab", hwnd("hwnd")), m("SetActiveAlt", hwnd("hwnd")),
    ]),
    com("ITaskbarList2", "{602d4995-b13a-429b-a66e-1935e44f4317}", `${WS}.ITaskbarList`, [
      m("MarkFullscreenWindow", hwnd("hwnd"), ["fFullscreen", { val: `${WF}.BOOL` }]),
    ]),
    com("ITaskbarList3", "{ea1afb91-9e28-4b86-90e9-9e9f8a5eefaf}", `${WS}.ITaskbarList2`, [
      m("SetProgressValue", hwnd("hwnd"), ["ullCompleted", "u64"], ["ullTotal", "u64"]),
      m("SetProgressState", hwnd("hwnd"), ["tbpFlags", { val: `${WS}.TBPFLAG` }]),
      m("RegisterTab", hwnd("hwndTab"), hwnd("hwndMDI")),
      m("UnregisterTab", hwnd("hwndTab")),
      m("SetTabOrder", hwnd("hwndTab"), hwnd("hwndInsertBefore")),
      m("SetTabActive", hwnd("hwndTab"), hwnd("hwndMDI"), ["dwReserved", "u32"]),
      m("ThumbBarAddButtons", hwnd("hwnd"), ["cButtons", "u32"], ["pButton", { ptr: { val: `${WS}.THUMBBUTTON` } }, "in", [["NativeArrayInfo", 1]]]),
      m("ThumbBarUpdateButtons", hwnd("hwnd"), ["cButtons", "u32"], ["pButton", { ptr: { val: `${WS}.THUMBBUTTON` } }, "in", [["NativeArrayInfo", 1]]]),
      m("ThumbBarSetImageList", hwnd("hwnd"), ["himl", { val: "Windows.Win32.UI.Controls.HIMAGELIST" }]),
      m("SetOverlayIcon", hwnd("hwnd"), ["hIcon", { val: `${WM}.HICON` }], ["pszDescription", { val: `${WF}.PCWSTR` }, "opt", [["Const"]]]),
      m("SetThumbnailTooltip", hwnd("hwnd"), ["pszTip", { val: `${WF}.PCWSTR` }, "opt", [["Const"]]]),
      m("SetThumbnailClip", hwnd("hwnd"), ["prcClip", { ptr: { val: `${WF}.RECT` } }, "in"]),
    ], [["SupportedOSPlatform", "windows6.1"]]),
    { kind: "coclass", win32: true, ns: WS, name: "FileOpenDialog", guid: "{dc1c5a9c-e88a-4dde-a5a1-60f82a20aef7}" },
    { kind: "coclass", win32: true, ns: WS, name: "FileSaveDialog", guid: "{c0b4e2f3-ba21-4773-8dba-335ec946eb8b}" },
    { kind: "coclass", win32: true, ns: WS, name: "TaskbarList", guid: "{56fdf344-fd6d-11d0-958a-006097c9a090}" },
  ],
};
