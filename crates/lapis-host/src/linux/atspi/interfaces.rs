//! The AT-SPI2 interfaces the adapter exports, declared after at-spi2-core's introspection XML (`xml/*.xml`), and
//! the numeric enums it answers with (`AtspiRole`, `AtspiStateType`, `AtspiRelationType` of `atspi-constants.h`).
use lith_dbus::server::{Interface, Method, Property, Signal};

pub const ACCESSIBLE: &str = "org.a11y.atspi.Accessible";
pub const APPLICATION: &str = "org.a11y.atspi.Application";
pub const COMPONENT: &str = "org.a11y.atspi.Component";
pub const ACTION: &str = "org.a11y.atspi.Action";
pub const TEXT: &str = "org.a11y.atspi.Text";
pub const VALUE: &str = "org.a11y.atspi.Value";
pub const EDITABLE_TEXT: &str = "org.a11y.atspi.EditableText";
pub const SELECTION: &str = "org.a11y.atspi.Selection";
pub const CACHE: &str = "org.a11y.atspi.Cache";
pub const REGISTRY_IFACE: &str = "org.a11y.atspi.Registry";
/// Where the cache object and the registry live.
pub const CACHE_PATH: &str = "/org/a11y/atspi/cache";
pub const REGISTRY_PATH: &str = "/org/a11y/atspi/registry";
/// One `Cache` item: (object, application, parent, index in parent, child count, interfaces, name, role, description,
/// states) — at-spi2-core 2.x `cache.xml`.
pub const CACHE_ITEM_SIG: &str = "((so)(so)(so)iiassusau)";

const fn m(name: &'static str, args: &'static str, out: &'static str) -> Method {
    Method { name, args, out }
}
const fn p(name: &'static str, sig: &'static str) -> Property {
    Property { name, sig, write: false }
}
/// Every AT-SPI event signal has the one body `(kind, detail1, detail2, any_data, properties)`.
pub const EVENT_SIG: &str = "siiva{sv}";
const fn ev(name: &'static str) -> Signal {
    Signal { name, sig: EVENT_SIG }
}

pub static ACCESSIBLE_IFACE: Interface = Interface {
    name: ACCESSIBLE,
    methods: &[
        m("GetChildAtIndex", "i", "(so)"),
        m("GetChildren", "", "a(so)"),
        m("GetIndexInParent", "", "i"),
        m("GetRelationSet", "", "a(ua(so))"),
        m("GetRole", "", "u"),
        m("GetRoleName", "", "s"),
        m("GetLocalizedRoleName", "", "s"),
        m("GetState", "", "au"),
        m("GetAttributes", "", "a{ss}"),
        m("GetApplication", "", "(so)"),
        m("GetInterfaces", "", "as"),
    ],
    properties: &[
        p("Name", "s"),
        p("Description", "s"),
        p("Parent", "(so)"),
        p("ChildCount", "i"),
        p("Locale", "s"),
        p("AccessibleId", "s"),
        p("HelpText", "s"),
    ],
    signals: &[],
};

pub static APPLICATION_IFACE: Interface = Interface {
    name: APPLICATION,
    methods: &[m("GetLocale", "u", "s")],
    properties: &[p("ToolkitName", "s"), p("Version", "s"), p("AtspiVersion", "s"), Property { name: "Id", sig: "i", write: true }],
    signals: &[],
};

pub static COMPONENT_IFACE: Interface = Interface {
    name: COMPONENT,
    methods: &[
        m("Contains", "iiu", "b"),
        m("GetAccessibleAtPoint", "iiu", "(so)"),
        m("GetExtents", "u", "(iiii)"),
        m("GetPosition", "u", "ii"),
        m("GetSize", "", "ii"),
        m("GetLayer", "", "u"),
        m("GetMDIZOrder", "", "n"),
        m("GrabFocus", "", "b"),
        m("GetAlpha", "", "d"),
        m("SetExtents", "iiiiu", "b"),
        m("SetPosition", "iiu", "b"),
        m("SetSize", "ii", "b"),
        m("ScrollTo", "u", "b"),
        m("ScrollToPoint", "uii", "b"),
    ],
    properties: &[],
    signals: &[],
};

pub static ACTION_IFACE: Interface = Interface {
    name: ACTION,
    methods: &[
        m("GetDescription", "i", "s"),
        m("GetName", "i", "s"),
        m("GetLocalizedName", "i", "s"),
        m("GetKeyBinding", "i", "s"),
        m("GetActions", "", "a(sss)"),
        m("DoAction", "i", "b"),
    ],
    properties: &[p("NActions", "i")],
    signals: &[],
};

pub static TEXT_IFACE: Interface = Interface {
    name: TEXT,
    methods: &[
        m("GetStringAtOffset", "iu", "sii"),
        m("GetText", "ii", "s"),
        m("SetCaretOffset", "i", "b"),
        m("GetTextBeforeOffset", "iu", "sii"),
        m("GetTextAtOffset", "iu", "sii"),
        m("GetTextAfterOffset", "iu", "sii"),
        m("GetCharacterAtOffset", "i", "i"),
        m("GetAttributeValue", "is", "s"),
        m("GetAttributes", "i", "a{ss}ii"),
        m("GetDefaultAttributes", "", "a{ss}"),
        m("GetCharacterExtents", "iu", "iiii"),
        m("GetOffsetAtPoint", "iiu", "i"),
        m("GetNSelections", "", "i"),
        m("GetSelection", "i", "ii"),
        m("AddSelection", "ii", "b"),
        m("RemoveSelection", "i", "b"),
        m("SetSelection", "iii", "b"),
        m("GetRangeExtents", "iiu", "iiii"),
        m("GetDefaultAttributeSet", "", "a{ss}"),
    ],
    properties: &[p("CharacterCount", "i"), p("CaretOffset", "i")],
    signals: &[],
};

pub static EDITABLE_TEXT_IFACE: Interface = Interface {
    name: EDITABLE_TEXT,
    methods: &[
        m("SetTextContents", "s", "b"),
        m("InsertText", "isi", "b"),
        m("CopyText", "ii", ""),
        m("CutText", "ii", "b"),
        m("DeleteText", "ii", "b"),
        m("PasteText", "i", "b"),
    ],
    properties: &[],
    signals: &[],
};

pub static SELECTION_IFACE: Interface = Interface {
    name: SELECTION,
    methods: &[
        m("GetSelectedChild", "i", "(so)"),
        m("SelectChild", "i", "b"),
        m("DeselectSelectedChild", "i", "b"),
        m("IsChildSelected", "i", "b"),
        m("SelectAll", "", "b"),
        m("ClearSelection", "", "b"),
        m("DeselectChild", "i", "b"),
    ],
    properties: &[p("NSelectedChildren", "i")],
    signals: &[],
};

pub static CACHE_IFACE: Interface = Interface {
    name: CACHE,
    methods: &[m("GetItems", "", "a((so)(so)(so)iiassusau)")],
    properties: &[],
    signals: &[Signal { name: "AddAccessible", sig: CACHE_ITEM_SIG }, Signal { name: "RemoveAccessible", sig: "(so)" }],
};

pub static VALUE_IFACE: Interface = Interface {
    name: VALUE,
    methods: &[],
    properties: &[
        p("MinimumValue", "d"),
        p("MaximumValue", "d"),
        p("MinimumIncrement", "d"),
        Property { name: "CurrentValue", sig: "d", write: true },
        p("Text", "s"),
    ],
    signals: &[],
};

pub static EVENT_OBJECT: Interface = Interface {
    name: "org.a11y.atspi.Event.Object",
    methods: &[],
    properties: &[],
    signals: &[
        ev("StateChanged"),
        ev("ChildrenChanged"),
        ev("PropertyChange"),
        ev("BoundsChanged"),
        ev("Announcement"),
        ev("TextChanged"),
        ev("TextCaretMoved"),
        ev("TextSelectionChanged"),
        ev("SelectionChanged"),
    ],
};
pub static EVENT_FOCUS: Interface = Interface { name: "org.a11y.atspi.Event.Focus", methods: &[], properties: &[], signals: &[ev("Focus")] };

/// `AtspiRole` values (the subset the mapping uses).
pub mod role {
    pub const ALERT: u32 = 2;
    pub const CANVAS: u32 = 6;
    pub const CHECK_BOX: u32 = 7;
    pub const CHECK_MENU_ITEM: u32 = 8;
    pub const COLUMN_HEADER: u32 = 10;
    pub const COMBO_BOX: u32 = 11;
    pub const DATE_EDITOR: u32 = 12;
    pub const DIALOG: u32 = 16;
    pub const FRAME: u32 = 23;
    pub const IMAGE: u32 = 27;
    pub const LABEL: u32 = 29;
    pub const LIST: u32 = 31;
    pub const LIST_ITEM: u32 = 32;
    pub const MENU: u32 = 33;
    pub const MENU_BAR: u32 = 34;
    pub const MENU_ITEM: u32 = 35;
    pub const PAGE_TAB: u32 = 37;
    pub const PAGE_TAB_LIST: u32 = 38;
    pub const PANEL: u32 = 39;
    pub const PASSWORD_TEXT: u32 = 40;
    pub const PROGRESS_BAR: u32 = 42;
    pub const BUTTON: u32 = 43;
    pub const RADIO_BUTTON: u32 = 44;
    pub const RADIO_MENU_ITEM: u32 = 45;
    pub const ROW_HEADER: u32 = 47;
    pub const SCROLL_BAR: u32 = 48;
    pub const SCROLL_PANE: u32 = 49;
    pub const SEPARATOR: u32 = 50;
    pub const SLIDER: u32 = 51;
    pub const SPIN_BUTTON: u32 = 52;
    pub const STATUS_BAR: u32 = 54;
    pub const TABLE: u32 = 55;
    pub const TABLE_CELL: u32 = 56;
    pub const TOGGLE_BUTTON: u32 = 62;
    pub const TOOL_BAR: u32 = 63;
    pub const TOOL_TIP: u32 = 64;
    pub const TREE: u32 = 65;
    pub const TREE_TABLE: u32 = 66;
    pub const UNKNOWN: u32 = 67;
    pub const WINDOW: u32 = 69;
    pub const PARAGRAPH: u32 = 73;
    pub const APPLICATION: u32 = 75;
    pub const EMBEDDED: u32 = 78;
    pub const ENTRY: u32 = 79;
    pub const CAPTION: u32 = 81;
    pub const DOCUMENT_FRAME: u32 = 82;
    pub const HEADING: u32 = 83;
    pub const SECTION: u32 = 85;
    pub const FORM: u32 = 87;
    pub const LINK: u32 = 88;
    pub const TABLE_ROW: u32 = 90;
    pub const TREE_ITEM: u32 = 91;
    pub const COMMENT: u32 = 97;
    pub const LIST_BOX: u32 = 98;
    pub const NOTIFICATION: u32 = 101;
    pub const LEVEL_BAR: u32 = 103;
    pub const BLOCK_QUOTE: u32 = 105;
    pub const DEFINITION: u32 = 108;
    pub const ARTICLE: u32 = 109;
    pub const LANDMARK: u32 = 110;
    pub const LOG: u32 = 111;
    pub const MARQUEE: u32 = 112;
    pub const MATH: u32 = 113;
    pub const TIMER: u32 = 115;
    pub const STATIC: u32 = 116;
    pub const DESCRIPTION_TERM: u32 = 122;
    pub const DESCRIPTION_VALUE: u32 = 123;
    pub const CONTENT_DELETION: u32 = 125;
    pub const CONTENT_INSERTION: u32 = 126;
    pub const MARK: u32 = 127;
}

/// `AtspiStateType`: bit `n` of the two-word `GetState` set; `STATE_NAMES[n]` is the `StateChanged` kind.
pub mod state {
    pub const ACTIVE: u32 = 1;
    pub const BUSY: u32 = 3;
    pub const CHECKED: u32 = 4;
    pub const COLLAPSED: u32 = 5;
    pub const EDITABLE: u32 = 7;
    pub const ENABLED: u32 = 8;
    pub const EXPANDABLE: u32 = 9;
    pub const EXPANDED: u32 = 10;
    pub const FOCUSABLE: u32 = 11;
    pub const FOCUSED: u32 = 12;
    pub const HORIZONTAL: u32 = 14;
    pub const MODAL: u32 = 16;
    pub const MULTI_LINE: u32 = 17;
    pub const MULTISELECTABLE: u32 = 18;
    pub const PRESSED: u32 = 20;
    pub const SELECTABLE: u32 = 22;
    pub const SELECTED: u32 = 23;
    pub const SENSITIVE: u32 = 24;
    pub const SHOWING: u32 = 25;
    pub const SINGLE_LINE: u32 = 26;
    pub const VERTICAL: u32 = 29;
    pub const VISIBLE: u32 = 30;
    pub const INDETERMINATE: u32 = 32;
    pub const REQUIRED: u32 = 33;
    pub const INVALID_ENTRY: u32 = 36;
    pub const CHECKABLE: u32 = 41;
    pub const HAS_POPUP: u32 = 42;
    pub const READ_ONLY: u32 = 43;
}
pub const STATE_NAMES: [&str; 44] = [
    "invalid", "active", "armed", "busy", "checked", "collapsed", "defunct", "editable", "enabled", "expandable", "expanded",
    "focusable", "focused", "has-tooltip", "horizontal", "iconified", "modal", "multi-line", "multiselectable", "opaque",
    "pressed", "resizable", "selectable", "selected", "sensitive", "showing", "single-line", "stale", "transient", "vertical",
    "visible", "manages-descendants", "indeterminate", "required", "truncated", "animated", "invalid-entry",
    "supports-autocompletion", "selectable-text", "is-default", "visited", "checkable", "has-popup", "read-only",
];

/// `AtspiRelationType` values.
pub mod relation {
    pub const LABELLED_BY: u32 = 2;
    pub const CONTROLLER_FOR: u32 = 3;
    pub const DESCRIBED_BY: u32 = 18;
    pub const DETAILS: u32 = 19;
}

/// `AtspiCoordType`.
pub const COORD_SCREEN: u32 = 0;
pub const COORD_WINDOW: u32 = 1;
pub const COORD_PARENT: u32 = 2;
