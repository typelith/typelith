//! TC-A0 memory requests run synchronously on the isolate owner. Only bytes
//! and decoded metadata leave this scope, never a live reference.
use super::*;
use lith_abi::{BytesObject, ObjectHeader, TYPE_BYTES};
use lith_core::mem_probe;
use lith_inspector::dev::{ErrorCode, Reply, RpcError, Value as V};

fn invalid() -> RpcError {
    RpcError::new(ErrorCode::InvalidParams, "Invalid memory range or target")
}
fn unavailable() -> RpcError {
    RpcError::new(ErrorCode::Unavailable, "Memory target unavailable")
}

fn range(p: &Packet, size: usize) -> Result<(usize, usize), RpcError> {
    let number = |v: &Packet| {
        v.as_u64()
            .and_then(|n| usize::try_from(n).ok())
            .ok_or_else(invalid)
    };
    let offset = p.get("offset").map(number).transpose()?.unwrap_or(0);
    let length = number(p.field("length"))?;
    if length > mem_probe::MAX_READ || offset.checked_add(length).is_none_or(|end| end > size) {
        return Err(invalid());
    }
    Ok((offset, length))
}

impl Session {
    pub(super) fn read_memory(&self, heap: &Heap, owner: &str, p: &Packet) -> Reply {
        if ["address", "frameId", "objectId"]
            .iter()
            .filter(|k| p.get(k).is_some())
            .count()
            != 1
        {
            return Err(invalid());
        }
        if p.get("address").is_some() {
            // A gateway-supplied parameter cannot attest the project's ffi grant.
            return Err(RpcError::new(
                ErrorCode::Refused,
                "No project FFI authorization",
            ));
        }
        if let Some(frame) = p.get("frameId") {
            if !self.paused {
                return Err(RpcError::new(ErrorCode::State, "Not paused"));
            }
            let name = p.field("binding").as_str().ok_or_else(invalid)?;
            let index = self
                .debug
                .index(&value!({"callFrameId":frame}))
                .map_err(|_| unavailable())?;
            let (storage, bytes) = self
                .debug
                .with_frame(heap, index, |f| {
                    f.function
                        .sites
                        .get(&f.site)
                        .and_then(|d| d.binding(&f.roots, name))
                        .ok_or_else(unavailable)
                })
                .map_err(|_| unavailable())?;
            return Ok(V::Map(vec![
                ("storage".into(), V::Text(storage.into())),
                ("data".into(), V::Bytes(bytes.into())),
            ]));
        }
        let id = p.field("objectId").as_str().ok_or_else(invalid)?;
        let value = OBJECTS
            .with_borrow(|o| o.memory_target(owner, id))
            .ok_or_else(unavailable)?;
        // SAFETY: handles pin their allocation, `owned` validates heap membership,
        // and the owner does not pump, execute JS or collect during this read.
        let (base, size, header) = unsafe {
            heap::owned(heap, value).then_some(()).ok_or_else(unavailable)?;
            let ptr = value.0 as *mut ObjectHeader;
            let header = *ptr;
            if header.type_id() == TYPE_BYTES {
                let bytes = &*ptr.cast::<BytesObject>();
                (bytes.data as usize, bytes.length, header)
            } else {
                (ptr as usize, heap.allocator.allocation_size(ptr), header)
            }
        };
        let (offset, length) = range(p, size)?;
        let data = mem_probe::read(base.checked_add(offset).ok_or_else(invalid)?, length)
            .map_err(|_| unavailable())?;
        Ok(V::Map(vec![
            ("data".into(), V::Bytes(data.into())),
            ("refCount".into(), V::Uint(header.ref_count.into())),
            ("typeId".into(), V::Uint(header.type_id().0.into())),
            ("flags".into(), V::Uint(header.flags().into())),
        ]))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn range_is_bounded_before_probing() {
        assert_eq!(range(&value!({"offset":1,"length":7}), 8).unwrap(), (1, 7));
        for p in [
            value!({"offset":1,"length":8}),
            value!({"length":-1}),
            value!({"length":1,"offset":u64::MAX}),
            value!({"length":0,"offset":null}),
        ] {
            assert_eq!(range(&p, 8).unwrap_err().code, ErrorCode::InvalidParams);
        }
        assert!(range(&value!({"length":mem_probe::MAX_READ+1}), usize::MAX).is_err());
    }
}
