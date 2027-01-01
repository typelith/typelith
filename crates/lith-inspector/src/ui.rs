//! The UI and its source locations belong to the thread that registered them.
use crate::dev::{merge, Event, Reply, ResourceSnapshots, Snapshot, SnapshotError, Value};
use std::cell::{Cell, RefCell};

#[derive(Debug)]
pub struct Command<'a> {
    pub id: u64,
    pub owner: &'a str,
    pub method: &'a str,
    pub params: Value<'a>,
}

pub trait UiDomains: ResourceSnapshots {
    fn command(&mut self, request: &Command<'_>, events: &mut Vec<Event<'static>>) -> Reply;
    fn sync(&mut self, events: &mut Vec<Event<'static>>);
    fn disconnect(&mut self, owner: &str);
}

thread_local! {
    static UI: RefCell<Option<Box<dyn UiDomains>>> = const { RefCell::new(None) };
}

pub fn register(domains: Box<dyn UiDomains>) {
    UI.with(|ui| ui.replace(Some(domains)));
}

pub fn unregister() {
    let _ = UI.try_with(|ui| ui.take());
}

pub fn registered() -> bool {
    UI.with_borrow(Option::is_some)
}

/// Freeze T1 first, then ask T0 for the same scene.
/// No UI and a T0 that does not answer in time are distinct states.
pub fn resource_snapshot() -> Result<Option<Snapshot>, SnapshotError> {
    UI.with_borrow(|ui| {
        let Some(provider) = ui.as_ref() else {
            return Ok(None);
        };
        let t1 = provider.t1_images();
        let t0 = provider.t0_textures(t1.scene_seq);
        merge(&t1, t0.as_deref()).map(Some)
    })
}

pub fn command(request: &Command<'_>, events: &mut Vec<Event<'static>>) -> Option<Reply> {
    UI.with_borrow_mut(|ui| Some(ui.as_mut()?.command(request, events)))
}

pub fn sync(events: &mut Vec<Event<'static>>) {
    UI.with_borrow_mut(|ui| {
        if let Some(ui) = ui {
            ui.sync(events);
        }
    });
}

pub fn disconnect(owner: &str) {
    UI.with_borrow_mut(|ui| {
        if let Some(ui) = ui {
            ui.disconnect(owner);
        }
    });
}

/// A source position in a parsed script, CDP 0-based UTF-16.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Location {
    pub script_id: String,
    pub url: String,
    pub line: u32,
    pub column: u32,
}

thread_local! {
    static LOCATOR: Cell<Option<Locator>> = const { Cell::new(None) };
}

#[derive(Clone, Copy)]
pub struct Locator {
    /// The innermost user `.tsx` frame of the current stack.
    pub here: fn() -> Option<Location>,
    /// A line of a parsed script as it was compiled; the file on disk may be newer or on another machine.
    pub line: fn(script_id: &str, line: u32) -> Option<String>,
}

pub fn set_locator(locator: Option<Locator>) {
    let _ = LOCATOR.try_with(|l| l.set(locator));
}
pub fn locate() -> Option<Location> {
    LOCATOR.with(|l| l.get()).and_then(|l| (l.here)())
}
pub fn source_line(l: &Location) -> Option<String> {
    LOCATOR.with(|c| c.get()).and_then(|f| (f.line)(&l.script_id, l.line))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dev::*;
    use crate::{value, Fields};
    impl ResourceSnapshots for Echo {
        fn t1_images(&self) -> Snapshot {
            Snapshot {
                scene_seq: 0,
                resources: Default::default(),
            }
        }
        fn t0_textures(&self, _: u64) -> Option<std::sync::Arc<Snapshot>> {
            Some(self.t1_images().into())
        }
    }

    struct Echo(Vec<String>);
    impl UiDomains for Echo {
        fn command(&mut self, c: &Command<'_>, events: &mut Vec<Event<'static>>) -> Reply {
            events.push(Event {
                owner: Owner::One(c.owner.to_string().into()),
                method: "DOM.setChildNodes".into(),
                params: value!({}),
            });
            Ok(value!({"method":c.method}))
        }
        fn sync(&mut self, events: &mut Vec<Event<'static>>) {
            events.push(Event {
                owner: Owner::All,
                method: "DOM.childNodeCountUpdated".into(),
                params: value!({}),
            });
        }
        fn disconnect(&mut self, owner: &str) {
            self.0.push(owner.into());
        }
    }

    #[test]
    fn routes_only_on_the_registering_thread() {
        let mut events = Vec::new();
        assert!(command(
            &Command {
                id: 1,
                owner: "c",
                method: "DOM.enable",
                params: value!({})
            },
            &mut events
        )
        .is_none());
        register(Box::new(Echo(Vec::new())));
        assert_eq!(resource_snapshot().unwrap().unwrap().scene_seq, 0);
        assert_eq!(
            command(
                &Command {
                    id: 1,
                    owner: "c",
                    method: "DOM.enable",
                    params: value!({})
                },
                &mut events
            )
            .unwrap()
            .unwrap()
            .field("method")
            .as_str(),
            Some("DOM.enable")
        );
        sync(&mut events);
        assert_eq!(events.len(), 2);
        std::thread::spawn(|| assert!(!registered()))
            .join()
            .unwrap();
        unregister();
        assert!(!registered());
        assert!(resource_snapshot().unwrap().is_none());
        fn here() -> Option<Location> {
            Some(Location {
                script_id: "1".into(),
                url: "file:///a.tsx".into(),
                line: 2,
                column: 4,
            })
        }
        set_locator(Some(Locator { here, line: |_, _| None }));
        assert_eq!(locate().unwrap().line, 2);
        set_locator(None);
        assert!(locate().is_none());
    }
}
