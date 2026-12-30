//! Posting to an isolate from any thread.

// The native embed API accepts immediate, byte and detached payloads. Only
// detached handles cross the managed compiler ABI.
extern "C" {
    pub fn lith_post(reference: *mut lith_abi::IsolateReference, message: lith_abi::Message);
}
