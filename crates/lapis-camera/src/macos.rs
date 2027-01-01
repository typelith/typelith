//! The camera module is also used to type check other targets. Its declarations
//! are the same everywhere. Only macOS has the producer.
use lith::{Promise, Scope, __native::StaticCompletion};
#[cfg(target_os = "macos")]
use lapis_host::external::camera::Camera;
#[cfg(not(target_os = "macos"))]
enum Camera {}

#[lith::class]
#[repr(C)]
#[derive(Clone)]
pub struct MacCamera {
    inner: std::sync::Arc<Camera>,
}

impl lith::ValueCodec for MacCamera {
    fn encode<'h>(self, scope: &Scope<'h>) -> lith::Result<lith::Managed<'h, lith::Any>> {
        Ok(self.into_managed(scope)?.erase())
    }
    fn decode(value: lith::Managed<'_, lith::Any>) -> lith::Result<Self> {
        let scope = value.decode_scope();
        value.downcast::<Self>()?.with(&scope, |v| v.clone())
    }
}

macro_rules! mac {
    ($body:expr) => {{
        #[cfg(target_os = "macos")]
        { $body }
        #[cfg(not(target_os = "macos"))]
        { Err(lith::SysError::new("ENOSYS", "camera", "requires macOS").into()) }
    }};
}

#[cfg(target_os = "macos")]
fn submit(scope: &mut Scope<'_>, completion: StaticCompletion, issue: impl FnOnce(Box<dyn FnOnce(Vec<u8>) + Send>))
    -> lith::Result<Promise<Vec<u8>>> {
    // Submit before yielding to the isolate so a close cannot overtake a read.
    let (reply, done) = lith_core::reply::channel("camera operation dropped");
    issue(done);
    completion.scalar(scope, async move { Ok(reply.await) })
}

#[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
#[lith::methods]
impl MacCamera {
    pub fn declared() -> lith::Result<bool> { mac!(Ok(Camera::declared())) }
    #[lith(constructor)]
    pub fn new() -> lith::Result<MacCamera> { mac!(Ok(Self { inner: Camera::create() })) }

    pub fn failed(&self) -> lith::Result<bool> { mac!(Ok(self.inner.failed())) }
    pub fn formats(&self) -> lith::Result<Vec<String>> { mac!(Ok(self.inner.formats())) }
    pub fn preview(&self) -> lith::Result<u32> { mac!(Ok(self.inner.preview())) }
    pub fn detach(&self, ticket: u32) -> lith::Result<()> { mac!(Ok(self.inner.detach(ticket))) }
    pub fn stop(&self) -> lith::Result<()> { mac!(Ok(self.inner.stop())) }

    pub fn start(scope: &mut Scope<'_>, camera: MacCamera, user: bool, completion: StaticCompletion) -> lith::Result<Promise<Vec<u8>>> {
        mac!(submit(scope, completion, |done| camera.inner.start(user, done)))
    }
    pub fn close(scope: &mut Scope<'_>, camera: MacCamera, completion: StaticCompletion) -> lith::Result<Promise<Vec<u8>>> {
        mac!(submit(scope, completion, |done| camera.inner.close(done)))
    }
    pub fn capture(scope: &mut Scope<'_>, camera: MacCamera, completion: StaticCompletion) -> lith::Result<Promise<Vec<u8>>> {
        mac!(submit(scope, completion, |done| camera.inner.capture(done)))
    }
    pub fn read(scope: &mut Scope<'_>, camera: MacCamera, formats: Vec<String>, completion: StaticCompletion) -> lith::Result<Promise<Vec<u8>>> {
        mac!(submit(scope, completion, |done| camera.inner.read(formats, done)))
    }
}
