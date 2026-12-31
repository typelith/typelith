//! The connection of a debugger to its client, as the debugger sees it. The debugger is part of every runtime, and its object with
//! it; the authenticated transport (`lith-dev-transport`) and its cryptography are not to be. So the debugger names only this
//! interface, and `lith-hot` brings the transport in the programs that name it.
use std::{io, sync::OnceLock};

/// The largest message.
pub const MAX_BODY: usize = 16 * 1024 * 1024;

pub trait Sender: Send {
    fn send(&mut self, body: &[u8]) -> io::Result<()>;
    fn stopper(&self) -> io::Result<Box<dyn Stopper>>;
    /// Says that nothing more comes.
    fn close(self: Box<Self>) -> io::Result<()>;
}
pub trait Receiver: Send {
    /// None: the peer closed the connection in order.
    fn receive(&mut self) -> io::Result<Option<Vec<u8>>>;
}
/// Ends the connection from another thread, also while a write waits.
pub trait Stopper: Send + Sync {
    fn stop(&self);
}
pub type Link = (Box<dyn Sender>, Box<dyn Receiver>);
/// None: nobody waits for this program.
pub type Open = fn() -> io::Result<Option<Link>>;

static OPEN: OnceLock<Open> = OnceLock::new();

/// Before `main` runs any of the program.
pub fn register(open: Open) {
    OPEN.get_or_init(|| open);
}
/// A new connection. None in a program without a transport.
pub fn open() -> io::Result<Option<Link>> {
    OPEN.get().map_or(Ok(None), |open| open())
}
