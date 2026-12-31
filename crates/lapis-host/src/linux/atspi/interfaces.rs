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
    macro_rules! roles {
        ($($name:ident = $number:literal, $english:literal;)*) => {
            $(pub const $name: u32 = $number;)*

            /// `GetRoleName`: at-spi2-core's English name.
            pub fn name(role: u32) -> &'static str {
                match role {
                    $($name => $english,)*
                    _ => "unknown",
                }
            }
        };
    }

    roles! {
        ALERT = 2, "alert";
        CANVAS = 6, "canvas";
        CHECK_BOX = 7, "check box";
        CHECK_MENU_ITEM = 8, "check menu item";
        COLUMN_HEADER = 10, "column header";
        COMBO_BOX = 11, "combo box";
        DATE_EDITOR = 12, "date editor";
        DIALOG = 16, "dialog";
        FRAME = 23, "frame";
        IMAGE = 27, "image";
        LABEL = 29, "label";
        LIST = 31, "list";
        LIST_ITEM = 32, "list item";
        MENU = 33, "menu";
        MENU_BAR = 34, "menu bar";
        MENU_ITEM = 35, "menu item";
        PAGE_TAB = 37, "page tab";
        PAGE_TAB_LIST = 38, "page tab list";
        PANEL = 39, "panel";
        PASSWORD_TEXT = 40, "password text";
        PROGRESS_BAR = 42, "progress bar";
        BUTTON = 43, "push button";
        RADIO_BUTTON = 44, "radio button";
        RADIO_MENU_ITEM = 45, "radio menu item";
        ROW_HEADER = 47, "row header";
        SCROLL_BAR = 48, "scroll bar";
        SCROLL_PANE = 49, "scroll pane";
        SEPARATOR = 50, "separator";
        SLIDER = 51, "slider";
        SPIN_BUTTON = 52, "spin button";
        STATUS_BAR = 54, "status bar";
        TABLE = 55, "table";
        TABLE_CELL = 56, "table cell";
        TOGGLE_BUTTON = 62, "toggle button";
        TOOL_BAR = 63, "tool bar";
        TOOL_TIP = 64, "tool tip";
        TREE = 65, "tree";
        TREE_TABLE = 66, "tree table";
        UNKNOWN = 67, "unknown";
        WINDOW = 69, "window";
        PARAGRAPH = 73, "paragraph";
        APPLICATION = 75, "application";
        EMBEDDED = 78, "embedded";
        ENTRY = 79, "entry";
        CAPTION = 81, "caption";
        DOCUMENT_FRAME = 82, "document frame";
        HEADING = 83, "heading";
        SECTION = 85, "section";
        FORM = 87, "form";
        LINK = 88, "link";
        TABLE_ROW = 90, "table row";
        TREE_ITEM = 91, "tree item";
        COMMENT = 97, "comment";
        LIST_BOX = 98, "list box";
        NOTIFICATION = 101, "notification";
        LEVEL_BAR = 103, "level bar";
        BLOCK_QUOTE = 105, "block quote";
        DEFINITION = 108, "definition";
        ARTICLE = 109, "article";
        LANDMARK = 110, "landmark";
        LOG = 111, "log";
        MARQUEE = 112, "marquee";
        MATH = 113, "math";
        TIMER = 115, "timer";
        STATIC = 116, "static";
        DESCRIPTION_TERM = 122, "description term";
        DESCRIPTION_VALUE = 123, "description value";
        CONTENT_DELETION = 125, "content deletion";
        CONTENT_INSERTION = 126, "content insertion";
        MARK = 127, "mark";
    }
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
