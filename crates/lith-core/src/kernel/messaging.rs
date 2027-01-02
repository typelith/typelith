use super::*;

pub struct IsolateReference {
    pub(super) raw: NonNull<abi::IsolateReference>,
}
// SAFETY: F's Reference is a separately owned Arc containing only synchronized state.
unsafe impl Send for IsolateReference {}
unsafe impl Sync for IsolateReference {}
impl Clone for IsolateReference {
    fn clone(&self) -> Self {
        Self {
            raw: NonNull::new(unsafe { abi::lithrt_isolate_reference_clone(self.raw.as_ptr()) })
                .expect("live reference clone"),
        }
    }
}
impl Drop for IsolateReference {
    fn drop(&mut self) {
        unsafe { abi::lithrt_isolate_reference_release(self.raw.as_ptr()) }
    }
}
/// The tests have no runtime, and no test has a reference to an isolate. But they reach types that hold one, and the linker of Windows asks for
/// every function that is named, also where nothing calls it.
#[cfg(test)]
#[unsafe(no_mangle)]
extern "C" fn lithrt_isolate_reference_release(_: *mut abi::IsolateReference) {
    unreachable!("the tests of lith-core have no runtime")
}
impl Scope<'_> {
    pub fn isolate_reference(&self) -> Result<IsolateReference> {
        self.state.heap()?;
        let raw = unsafe { abi::lithrt_isolate_reference(self.state.iso) };
        Ok(IsolateReference {
            raw: NonNull::new(raw).ok_or(Error::ClosedScope)?,
        })
    }
}
pub enum Payload {
    Immediate(Immediate),
    Bytes(Vec<u8>),
}
pub struct Message {
    pub status: Status,
    pub payload: Payload,
}
impl From<Immediate> for Payload {
    fn from(v: Immediate) -> Self {
        Self::Immediate(v)
    }
}
impl From<Vec<u8>> for Payload {
    fn from(v: Vec<u8>) -> Self {
        Self::Bytes(v)
    }
}
unsafe extern "C" fn release_bytes(owner: *mut std::ffi::c_void) {
    // SAFETY: raw owner came from exactly one Box<Vec<u8>>, transferred with payload.
    drop(unsafe { Box::from_raw(owner.cast::<Vec<u8>>()) });
}
unsafe extern "C" fn release_zeroizing_bytes(owner: *mut std::ffi::c_void) {
    use zeroize::Zeroize;
    // SAFETY: raw owner came from exactly one Box<Box<[u8]>> in zeroizing_external_bytes.
    let mut boxed = unsafe { Box::from_raw(owner.cast::<Box<[u8]>>()) };
    boxed.zeroize();
}
pub(super) fn external_bytes(bytes: Vec<u8>) -> abi::ExternalBytes {
    let mut owner = Box::new(bytes);
    abi::ExternalBytes {
        data: owner.as_mut_ptr(),
        length: owner.len(),
        owner: Box::into_raw(owner).cast(),
        release: Some(release_bytes),
    }
}
pub(super) fn zeroizing_external_bytes(data: &[u8]) -> abi::ExternalBytes {
    let mut slice = vec![0u8; data.len()].into_boxed_slice();
    slice.copy_from_slice(data);
    let mut owner = Box::new(slice);
    abi::ExternalBytes {
        data: owner.as_mut_ptr(),
        length: owner.len(),
        owner: Box::into_raw(owner).cast(),
        release: Some(release_zeroizing_bytes),
    }
}
impl Payload {
    fn raw(self) -> abi::Payload {
        match self {
            Self::Immediate(v) => abi::Payload::Immediate(abi::Immediate::new(v.raw()).unwrap()),
            Self::Bytes(bytes) => abi::Payload::Bytes(external_bytes(bytes)),
        }
    }
}
/// A typed, cloneable mailbox destination. Posting transfers ownership even after shutdown.
pub struct Port<A> {
    pub(super) reference: IsolateReference,
    pub(super) id: PortId,
    pub(super) encode: Option<fn(A) -> Payload>,
    /// Owned-port single slot or FIFO: post_owned parks the value
    /// here and posts an immediate wake-up, so no message heap is built.
    pub(super) queue: Option<std::sync::Weak<owned_port::OwnedQueue<A>>>,
    pub(super) _args: PhantomData<fn(A)>,
}
impl<A> Clone for Port<A> {
    fn clone(&self) -> Self {
        Self {
            reference: self.reference.clone(),
            id: self.id,
            encode: self.encode,
            queue: self.queue.clone(),
            _args: PhantomData,
        }
    }
}
impl<A> Port<A> {
    /// Runtime bridge: the caller must validate the port's payload schema and generation.
    /// # Safety
    /// `id` must designate a port accepting A on `reference`'s isolate.
    pub unsafe fn from_runtime(reference: IsolateReference, id: PortId) -> Self
    where
        A: Into<Payload>,
    {
        Self {
            reference,
            id,
            encode: Some(Into::into),
            queue: None,
            _args: PhantomData,
        }
    }
    pub fn post(&self, value: A)
    where
        A: Send + 'static,
    {
        if let Some(encode) = self.encode {
            self.post_message(Message {
                status: abi::STATUS_OK,
                payload: encode(value),
            });
        } else {
            if self.post_owned(value).is_err() {
                self.cancel();
            }
        }
    }
    pub fn post_message(&self, message: Message) {
        unsafe {
            crate::lith_post(
                self.reference.raw.as_ptr(),
                abi::Message {
                    port: self.id,
                    status: message.status,
                    payload: message.payload.raw(),
                },
            )
        }
    }
    pub fn done(&self) {
        self.post_message(Message {
            status: abi::STATUS_DONE,
            payload: Immediate::Undefined.into(),
        });
    }
    pub fn cancel(&self) {
        self.post_message(Message {
            status: abi::STATUS_CANCELLED,
            payload: Immediate::Undefined.into(),
        });
    }
    pub fn unref(&self, scope: &Scope<'_>) -> Result<()> {
        self.set_referenced(scope, false)
    }
    pub fn set_referenced(&self, scope: &Scope<'_>, referenced: bool) -> Result<()> {
        scope.state.heap()?;
        unsafe { real::reference_scope(self.reference.raw.as_ptr(), scope.state.iso)? };
        unsafe { abi::lithrt_port_ref(scope.state.iso, self.id, referenced) };
        Ok(())
    }
    pub fn close(&self, scope: &Scope<'_>) -> Result<()> {
        scope.state.heap()?;
        unsafe { real::reference_scope(self.reference.raw.as_ptr(), scope.state.iso)? };
        unsafe {
            abi::lithrt_port_close(scope.state.iso, self.id);
        }
        Ok(())
    }
}
