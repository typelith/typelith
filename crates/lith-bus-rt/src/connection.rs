//! A connection to a bus, and what comes in over it.
use crate::failure;
use crate::values::{BusMessage, BusValues};
use lith::__native::StaticCompletion;
use lith::{Pinned, Port, Promise, Scope, SysError};
use lith_dbus::blocking::blocking;
use lith_dbus::client::Client;
use lith_dbus::conn::{session_address, system_address};
use lith_dbus::exports::{Declaration, Event, Exporter};
use lith_dbus::message::NO_REPLY_EXPECTED;
use lith_dbus::server::MethodError;
use lith_dbus::{Error, Fd, Message, Value};
use parking_lot::Mutex;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

/// Closed by `close`, or when the last object that uses it is collected.
#[lith::class]
#[repr(C)]
#[derive(Clone)]
pub struct BusConnection {
    client: Client,
}

#[lith::methods]
impl BusConnection {
    pub fn session_address() -> Result<String, SysError> {
        session_address().map_err(failure)
    }
    pub fn system_address() -> String {
        system_address()
    }
    pub async fn open(address: String) -> Result<BusConnection, SysError> {
        // the handshake waits for the bus
        blocking(move || Client::open(&address)).await.map(|client| BusConnection { client }).map_err(failure)
    }
    pub fn unique_name(&self) -> String {
        self.client.unique_name().to_owned()
    }
    pub fn closed(&self) -> bool {
        self.client.closed()
    }
    /// The calls that wait end with an error.
    pub fn close(&self) {
        self.client.close();
    }

    /// A method call with `values`. It is sent before this returns, so calls arrive in the order in which they were made.
    /// Every failure is a [`BusMessage`] with an error name. `timeout_ms` 0: no limit.
    #[allow(clippy::too_many_arguments)]
    #[lith(receiver)]
    pub fn call(
        this: Pinned<BusConnection>, scope: &mut Scope<'_>, destination: String, path: String, interface: String, member: String,
        values: Pinned<BusValues>, no_reply: bool, timeout_ms: u32, completion: StaticCompletion,
    ) -> lith::Result<Promise<BusMessage>> {
        let client = this.get(scope)?.with(scope, |c| c.client.clone())?;
        let (values, fds) = take(&values, scope)?;
        let destination = (!destination.is_empty()).then_some(destination);
        let reply = Message::method_call(destination.as_deref(), &path, Some(&interface), &member).with_values(&values).map(|m| {
            let mut m = m.with_fds(fds);
            if no_reply {
                m.flags |= NO_REPLY_EXPECTED;
            }
            client.call(m)
        });
        completion.scalar(scope, async move {
            let answered = match reply {
                Ok(reply) if timeout_ms == 0 => reply.await,
                Ok(reply) => tokio::time::timeout(Duration::from_millis(timeout_ms.into()), reply).await.unwrap_or_else(|_| {
                    client.forget_abandoned();
                    Err(Error::Remote { name: "org.freedesktop.DBus.Error.NoReply".into(), message: format!("no reply within {timeout_ms} ms") })
                }),
                Err(e) => Err(e),
            };
            Ok(answered.map_or_else(BusMessage::error, BusMessage::new))
        })
    }
}

fn take(values: &Pinned<BusValues>, scope: &mut Scope<'_>) -> lith::Result<(Vec<Value>, Vec<Fd>)> {
    values.get(scope)?.with_mut(scope, BusValues::take)
}

/// Something came: [`BusInbox::take`] gives the message of `ticket`.
#[lith::record]
pub struct BusEvent {
    /// 0 a signal, 1 a call of an exported method (answer it under `call`), 2 another program set a property, 3 the
    /// connection ended
    kind: u32,
    ticket: u32,
    call: u32,
}

#[derive(Default)]
struct Waiting {
    last: u32,
    messages: HashMap<u32, BusMessage>,
}

/// The signals of a connection and the calls of its exported objects. While it is open, the program keeps running.
#[lith::class]
#[repr(C)]
pub struct BusInbox {
    client: Client,
    exporter: Option<Exporter>,
    port: Option<Port<BusEvent>>,
    waiting: Arc<Mutex<Waiting>>,
}

fn exporter(this: &Pinned<BusInbox>, scope: &mut Scope<'_>) -> lith::Result<Exporter> {
    this.get(scope)?.with(scope, |i| i.exporter.clone())?.ok_or_else(|| failure(Error::Invalid("the connection is closed".into())).into())
}

#[lith::methods]
impl BusInbox {
    #[lith(record_port)]
    pub fn open(scope: &mut Scope<'_>, connection: Pinned<BusConnection>, events: Port<BusEvent>) -> lith::Result<Pinned<BusInbox>> {
        let client = connection.get(scope)?.with(scope, |c| c.client.clone())?;
        let waiting = Arc::new(Mutex::new(Waiting::default()));
        let post = {
            let (waiting, port) = (waiting.clone(), Mutex::new(events.clone()));
            Arc::new(move |kind: u32, call: u32, message: BusMessage| {
                // the lock is held until the event is posted: signals and calls arrive in the order of the connection
                let port = port.lock();
                let ticket = {
                    let mut w = waiting.lock();
                    while { w.last = w.last.wrapping_add(1); w.messages.contains_key(&w.last) } {}
                    let ticket = w.last;
                    w.messages.insert(ticket, message);
                    ticket
                };
                port.post(BusEvent { kind, ticket, call });
            })
        };
        let signal = post.clone();
        client.set_signal_handler(Some(Box::new(move |m| signal(0, 0, BusMessage::new(m)))));
        let exporter = Exporter::new(client.clone(), Box::new(move |e| match e {
            Event::Call { id, call } => post(1, id as u32, BusMessage::new(call)),
            Event::Set { path, interface, name, value, fds } => {
                let signature = value.sig().to_string();
                post(2, 0, BusMessage::of(Message { signature, ..Message::signal(&path, &interface, &name) }.with_fds(fds), vec![value]));
            }
            Event::Closed => post(3, 0, BusMessage::error(Error::Io("the connection ended".into()))),
        }));
        BusInbox { client, exporter: Some(exporter), port: Some(events), waiting }.into_managed(scope)?.pin()
    }

    pub fn take(&self, ticket: u32) -> Result<BusMessage, SysError> {
        self.waiting.lock().messages.remove(&ticket).ok_or_else(|| failure(Error::Invalid(format!("no message {ticket}"))))
    }

    /// Exports an interface at `path`. The lists have for each method its name, arguments and result, for each property its
    /// name, type and `r` or `rw`, for each signal its name and arguments.
    #[lith(receiver)]
    pub fn declare(this: Pinned<BusInbox>, scope: &mut Scope<'_>, path: String, name: String, methods: Vec<String>, properties: Vec<String>, signals: Vec<String>) -> lith::Result<()> {
        let declaration = Declaration {
            name,
            methods: methods.as_chunks().0.iter().cloned().map(|[name, arguments, result]| (name, arguments, result)).collect(),
            properties: properties.as_chunks().0.iter().cloned().map(|[name, signature, access]| (name, signature, access == "rw")).collect(),
            signals: signals.as_chunks().0.iter().cloned().map(|[name, arguments]| (name, arguments)).collect(),
        };
        exporter(&this, scope)?.declare(&path, &declaration).map(drop).map_err(|e| failure(e).into())
    }

    #[lith(receiver)]
    pub fn withdraw(this: Pinned<BusInbox>, scope: &mut Scope<'_>, path: String, interface: String) -> lith::Result<()> {
        exporter(&this, scope)?.withdraw(&path, &interface);
        Ok(())
    }

    /// The value of a property; `announce` sends `PropertiesChanged`.
    #[lith(receiver)]
    pub fn set_property(this: Pinned<BusInbox>, scope: &mut Scope<'_>, path: String, interface: String, name: String, value: Pinned<BusValues>, announce: bool) -> lith::Result<()> {
        let (exporter, (values, fds)) = (exporter(&this, scope)?, take(&value, scope)?);
        let value = values.into_iter().next().ok_or_else(|| failure(Error::Invalid("a property needs a value".into())))?;
        let set = if announce { Exporter::set_property_with_fds } else { Exporter::store };
        set(&exporter, &path, &interface, &name, value, fds).map_err(|e| failure(e).into())
    }

    #[lith(receiver)]
    pub fn emit(this: Pinned<BusInbox>, scope: &mut Scope<'_>, path: String, interface: String, name: String, values: Pinned<BusValues>) -> lith::Result<()> {
        let (exporter, (values, fds)) = (exporter(&this, scope)?, take(&values, scope)?);
        exporter.emit(&path, &interface, &name, &values, fds).map_err(|e| failure(e).into())
    }

    /// Answers the call of an event.
    #[lith(receiver)]
    pub fn answer(this: Pinned<BusInbox>, scope: &mut Scope<'_>, call: u32, values: Pinned<BusValues>) -> lith::Result<()> {
        let (exporter, (values, fds)) = (exporter(&this, scope)?, take(&values, scope)?);
        exporter.complete(call.into(), Ok(values), fds).map_err(|e| failure(e).into())
    }

    #[lith(receiver)]
    pub fn refuse(this: Pinned<BusInbox>, scope: &mut Scope<'_>, call: u32, name: String, message: String) -> lith::Result<()> {
        exporter(&this, scope)?.complete(call.into(), Err(MethodError::new(&name, message)), Vec::new()).map_err(|e| failure(e).into())
    }

    /// Nothing more comes, and the program may end. Calls that wait for an answer get an error.
    #[lith(receiver)]
    pub fn close(this: Pinned<BusInbox>, scope: &mut Scope<'_>) -> lith::Result<()> {
        let (client, exporter, port) = this.get(scope)?.with_mut(scope, |i| {
            i.waiting = Arc::default();
            (i.client.clone(), i.exporter.take(), i.port.take())
        })?;
        client.set_signal_handler(None);
        drop(exporter);
        if let Some(port) = port {
            port.close(scope)?;
        }
        Ok(())
    }
}
