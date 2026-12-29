//! Rows of `SemanticsKind` → `ui::semantics::Record` (the writing side: sendRecord in packages/lapis/src/host/native/native-a11y.ts).
use super::{protocol::SemanticsKind, NodeHandle};
use crate::ui::semantics::{Record, ACTIONS};
use accesskit::{AriaCurrent, HasPopup, Orientation, Role, Toggled};

// The code of an enum value is its index, in the order of the same-named table in native-a11y.ts.
const TRISTATE: [Toggled; 3] = [Toggled::False, Toggled::True, Toggled::Mixed];
const CURRENT: [AriaCurrent; 6] = [AriaCurrent::True, AriaCurrent::Page, AriaCurrent::Step, AriaCurrent::Location, AriaCurrent::Date, AriaCurrent::Time];
const ORIENTATION: [Orientation; 2] = [Orientation::Horizontal, Orientation::Vertical];
const HAS_POPUP: [HasPopup; 5] = [HasPopup::Menu, HasPopup::Listbox, HasPopup::Tree, HasPopup::Grid, HasPopup::Dialog];

/// AccessKit role name (right column of the PLATFORM table in `packages/lapis/src/a11y/roles.ts`) → `Role`; unknown is None.
pub(super) fn role_of(name: &str) -> Option<Role> {
    macro_rules! roles {
        ($($role:ident),* $(,)?) => {
            match name {
                $(stringify!($role) => Some(Role::$role),)*
                _ => None,
            }
        };
    }
    roles!(
        Window, Label, ScrollView, GenericContainer, Button, CheckBox, Switch, RadioButton, RadioGroup, Tab, TabList, TabPanel,
        Dialog, AlertDialog, Alert, Status, Log, Timer, Marquee, Menu, MenuBar, MenuItem, MenuItemCheckBox,
        MenuItemRadio, Splitter, Group, Region, Tooltip, Toolbar, Heading, Link, Image, List, ListItem,
        ListBox, ListBoxOption, ComboBox, TextInput, MultilineTextInput, PasswordInput, EmailInput,
        SearchInput, NumberInput, SpinButton, Slider, ProgressIndicator, Meter, ScrollBar, Tree, TreeItem,
        TreeGrid, Grid, GridCell, Row, RowGroup, Table, Cell, ColumnHeader, RowHeader, Navigation, Main,
        Banner, ContentInfo, Complementary, Form, Search, Article, Feed, Figure, Note, Document, Application,
        Paragraph, Blockquote, Code, Definition, Term, Caption, Mark, Strong, Emphasis, Time, Math,
        ContentDeletion, ContentInsertion,
    )
}

impl Record {
    /// One row of one field (text fields take `text`); an invalid value (unknown code, out-of-range number) is None, not a default.
    pub(super) fn set(&mut self, kind: SemanticsKind, value: f64, text: impl FnOnce() -> Option<String>) -> Option<()> {
        let count = || (value >= 0.0 && value.is_finite() && value.fract() == 0.0).then_some(value as usize);
        let bits = |n: usize| count().filter(|v| *v < 1 << n).map(|v| v as u32);
        let number = || value.is_finite().then_some(value);
        let node = || NodeHandle::from_number(value).map(|h| h.raw() as i64);
        match kind {
            SemanticsKind::Name => self.name = text()?,
            SemanticsKind::Description => self.description = text()?,
            SemanticsKind::Value => self.value = Some(text()?),
            SemanticsKind::Placeholder => self.placeholder = Some(text()?),
            SemanticsKind::KeyShortcuts => self.key_shortcuts = Some(text()?),
            SemanticsKind::RoleDescription => self.role_description = Some(text()?),
            SemanticsKind::AuthorId => self.author_id = Some(text()?),
            SemanticsKind::Flags => self.flags = bits(14)?,
            SemanticsKind::Checked => self.checked = Some(*TRISTATE.get(count()?)?),
            SemanticsKind::Pressed => self.pressed = Some(*TRISTATE.get(count()?)?),
            SemanticsKind::Level => self.level = Some(count()?),
            SemanticsKind::PositionInSet => self.posinset = Some(count()?),
            SemanticsKind::SetSize => self.setsize = Some(count()?),
            SemanticsKind::ValueNow => self.value_now = Some(number()?),
            SemanticsKind::ValueMin => self.value_min = Some(number()?),
            SemanticsKind::ValueMax => self.value_max = Some(number()?),
            SemanticsKind::Current => self.current = Some(*CURRENT.get(count()?)?),
            SemanticsKind::Orientation => self.orientation = Some(*ORIENTATION.get(count()?)?),
            SemanticsKind::HasPopup => self.has_popup = Some(*HAS_POPUP.get(count()?)?),
            SemanticsKind::Actions => {
                let mask = bits(ACTIONS.len())?;
                self.actions = ACTIONS.into_iter().enumerate().filter(|(i, _)| mask >> i & 1 == 1).map(|(_, a)| a).collect();
            }
            SemanticsKind::Controls => self.controls.push(node()?),
            SemanticsKind::DescribedBy => self.described_by.push(node()?),
            SemanticsKind::Details => self.details.push(node()?),
            SemanticsKind::ErrorMessage => self.error_message = Some(node()?),
            SemanticsKind::ActiveDescendant => self.active_descendant = Some(node()?),
            SemanticsKind::Children => self.children.push(node()?),
            _ => return None,
        }
        Some(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ui::semantics::{F_FOCUSABLE, F_HAS_EXPANDED};
    use accesskit::Action;
    type Fields = Record; // `SemanticsKind::Record` takes the name in the test

    #[test]
    fn a_record_takes_typed_rows_and_refuses_bad_values() {
        use SemanticsKind::*;
        let node = 16777217.0;
        let mut r = Fields { id: 5, role: Role::Button, ..Default::default() };
        for (kind, text) in [(Name, "保存"), (Description, "d"), (Value, "v"), (Placeholder, ""), (KeyShortcuts, "k"), (RoleDescription, "r"), (AuthorId, "a")] {
            r.set(kind, 0.0, || Some(text.into())).unwrap();
        }
        let rows = [
            (Flags, (F_FOCUSABLE | F_HAS_EXPANDED) as f64), (Checked, 2.0), (Pressed, 1.0), (Level, 2.0), (PositionInSet, 3.0), (SetSize, 4.0),
            (ValueNow, -0.5), (ValueMin, -1e300), (ValueMax, 1.5), (Current, 1.0), (Orientation, 1.0), (HasPopup, 4.0), (Actions, 11.0),
            (Controls, node), (Controls, node + 1.0), (DescribedBy, node), (Details, node), (ErrorMessage, node), (ActiveDescendant, node),
            (Children, node + 1.0), (Children, node),
        ];
        for (kind, value) in rows {
            r.set(kind, value, || None).unwrap();
        }
        let n = node as i64;
        assert_eq!(r, Fields {
            id: 5, role: Role::Button, name: "保存".into(), description: "d".into(), value: Some("v".into()), placeholder: Some(String::new()),
            key_shortcuts: Some("k".into()), role_description: Some("r".into()), author_id: Some("a".into()), flags: F_FOCUSABLE | F_HAS_EXPANDED,
            checked: Some(Toggled::Mixed), pressed: Some(Toggled::True), level: Some(2), posinset: Some(3), setsize: Some(4),
            value_now: Some(-0.5), value_min: Some(-1e300), value_max: Some(1.5), current: Some(AriaCurrent::Page),
            orientation: Some(accesskit::Orientation::Vertical), has_popup: Some(accesskit::HasPopup::Dialog),
            actions: vec![Action::Click, Action::Focus, Action::Expand], controls: vec![n, n + 1], described_by: vec![n], details: vec![n],
            error_message: Some(n), active_descendant: Some(n), children: vec![n + 1, n],
        });
        let bad = [
            (Flags, 16384.0), (Flags, 0.5), (Flags, -1.0), (Checked, 3.0), (Pressed, f64::NAN), (Level, -1.0), (Level, 1.5), (SetSize, f64::INFINITY),
            (ValueNow, f64::NAN), (Current, 6.0), (Orientation, 2.0), (HasPopup, 5.0), (Actions, 262144.0), (Children, 0.0), (Controls, node + 0.5),
            (Begin, 0.0), (Name, 0.0),
        ];
        for (kind, value) in bad {
            assert_eq!(r.set(kind, value, || None), None, "{kind:?} {value}");
        }
        assert_eq!(role_of("GenericContainer"), Some(Role::GenericContainer));
        assert_eq!(role_of("nope"), None);
    }
}
