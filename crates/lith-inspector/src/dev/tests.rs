use super::*;
use std::sync::mpsc;

struct Writer(mpsc::Sender<Event<'static>>);

impl EventSink for Writer {
    fn send(&self, event: Event<'static>) -> Result<(), RpcError> {
        self.0
            .send(event)
            .map_err(|_| RpcError::new(ErrorCode::State, "closed".to_owned()))
    }
}

#[test]
fn presenter_delivers_whole_event_without_pumping_owner() {
    let (tx, rx) = mpsc::channel();
    set_sink(Some(Arc::new(Writer(tx))));
    let presenter = sink().unwrap();
    let owners = ["b".to_owned(), "a".to_owned(), "b".to_owned()];
    let owner = Owner::from(owners.as_slice());
    std::thread::spawn(move || {
        assert!(sink().is_none());
        presenter
            .send(Event {
                owner,
                method: "Overlay.inspectNodeRequested".into(),
                params: Value::Uint(42),
            })
            .unwrap();
    })
    .join()
    .unwrap();
    let event = rx.try_recv().unwrap();
    assert_eq!(
        event.owner,
        Owner::Many(vec!["b".into(), "a".into(), "b".into()])
    );
    assert_eq!(event.method, "Overlay.inspectNodeRequested");
    assert_eq!(event.params, Value::Uint(42));
    assert_eq!(Owner::from(&owners[..0]), Owner::Many(vec![]));
    set_sink(None);
    assert!(sink().is_none());
}
