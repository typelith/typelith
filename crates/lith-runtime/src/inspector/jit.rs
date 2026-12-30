//! The JIT envelope is a private driver field, never part of CDP params.
//! It is consumed only in the owning isolate's certified pause loop.
use super::*;
use crate::{
    gc::count::{self, Birth},
    isolate::reflection,
    object::{native, string},
};
use lith_abi::{
    HotSegment, ObjectPtr, Status, STATUS_EXCEPTION, STATUS_OK, VAL_HOLE, VAL_UNDEFINED,
};
use lith_core::jit_exec::{self, EvalArena};

type Entry = unsafe extern "C" fn(
    *mut lith_abi::Isolate,
    Value,
    *mut lith_abi::StringHeader,
    *const Value,
    *mut u8,
    *const (),
) -> Status;

impl Session {
    pub(super) fn offer(&mut self) -> io::Result<()> {
        let page = jit_exec::page_size()?;
        if self.arena.is_none() {
            self.arena = Some(EvalArena::reserve(16 << 20)?);
        }
        let arena = self.arena.as_ref().unwrap();
        let base = arena.address() + arena.len() - arena.remaining();
        self.connection.event(Event::new(
            None,
            "evalArena",
            value!({
            "base":base.to_string(),"size":arena.remaining(),"page":page}),
        ))
    }

    // No Heap, Isolate, frames or OBJECTS reference can survive the call.
    pub(super) unsafe fn evaluate(
        &mut self,
        iso: *mut Isolate,
        cmd: &Packet,
    ) -> Result<Packet, RpcError> {
        if !self.paused
            || iso.is_null()
            || cmd.field("params").field("throwOnSideEffect").as_bool() != Some(false)
        {
            return Err(state("Not paused"));
        }
        let owner = cmd
            .field("owner")
            .as_str()
            .ok_or_else(|| invalid("Missing owner"))?;
        let context = cmd
            .field("context")
            .as_u64()
            .ok_or_else(|| invalid("Missing context"))?;
        let index = match cmd.field("method").as_str() {
            Some("Debugger.evaluateOnCallFrame") => self.debug.index(cmd.field("params"))?,
            Some("Runtime.evaluate") => 0,
            _ => return Err(invalid("Invalid evaluation")),
        };
        let e = cmd.field("evaluation");
        let bad = || invalid("Invalid evaluation batch");
        let member = e.field("member").as_str().ok_or_else(bad)?;
        let store = e.field("store").as_bool().ok_or_else(bad)?;
        let (receiver, args) = self.debug.with_frame(&(*iso).heap, index, |frame| {
            let read =
                |expr: &Packet| eval::read(&(*iso).heap, frame, expr.as_str().ok_or_else(bad)?);
            let receiver = read(e.field("receiver"))?;
            let args = e
                .field("args")
                .as_array()
                .ok_or_else(bad)?
                .iter()
                .map(read)
                .collect::<Result<Vec<_>, _>>()?;
            Ok::<_, RpcError>((receiver, args))
        })?;
        if !receiver.is_heap_ref() || (store && (args.len() != 1 || member.is_empty())) {
            return Err(invalid("Invalid receiver or arguments"));
        }
        let address = |v: &Packet| {
            v.as_str()
                .and_then(|s| s.parse::<usize>().ok())
                .ok_or_else(bad)
        };
        let rows = e.field("segments").as_array().ok_or_else(bad)?;
        let mut segments = Vec::with_capacity(rows.len());
        for row in rows {
            let Packet::Bytes(content) = row.field("content") else {
                return Err(bad());
            };
            segments.push(HotSegment {
                address: address(row.field("address"))?,
                size: row.field("size").as_u64().ok_or_else(bad)? as usize,
                protection: u8::try_from(row.field("protection").as_u64().ok_or_else(bad)?)
                    .map_err(|_| bad())?,
                content,
            });
        }
        let batch = self
            .arena
            .as_mut()
            .ok_or_else(bad)?
            .commit(segments, address(e.field("entry"))?)
            .map_err(|_| bad())?;
        let entry: Entry = std::mem::transmute(batch.entry());
        let target = if store {
            reflection::lithrt_reflect_set as *const ()
        } else if member.is_empty() {
            native::lithrt_call as *const ()
        } else {
            reflection::lithrt_reflect_call as *const ()
        };
        let mut result = VAL_UNDEFINED;
        let mut written = false;
        let out = if store {
            std::ptr::addr_of_mut!(written).cast()
        } else {
            std::ptr::addr_of_mut!(result).cast()
        };
        let pending = (*iso).exception();
        let trace = (*iso).throw_trace;
        count::retain(pending);
        for &v in &args {
            count::retain(v);
        }
        (*iso).set_exception(VAL_HOLE);
        // Suppress nested probes without changing the outer step token or
        // dropping its roots. The nested execution owns its own exception.
        EVALUATING.set(true);
        let key = if member.is_empty() {
            std::ptr::null_mut()
        } else {
            string::from_utf8(&mut (*iso).heap, member.as_bytes(), Birth::Normal)
        };
        let status = if !member.is_empty() && key.is_null() {
            lith_abi::STATUS_INVALID_ARGUMENT
        } else {
            let name = ObjectPtr::<lith_abi::StringHeader>::from_header(key.cast()).value();
            count::retain(name);
            let status = entry(iso.cast(), receiver, key, args.as_ptr(), out, target);
            count::release(&mut (*iso).heap, name);
            status
        };
        (*iso).set_exception(pending);
        EVALUATING.set(false);
        (*iso).throw_trace = trace;
        count::release(&mut (*iso).heap, pending);
        for &v in &args {
            count::release(&mut (*iso).heap, v);
        }
        if status == STATUS_EXCEPTION {
            return Err(RpcError::new(ErrorCode::Threw, "Evaluation threw"));
        }
        if status != STATUS_OK || store && !written {
            return Err(refused("Evaluation refused by runtime"));
        }
        if store {
            result = args[0];
        }
        let group = cmd
            .field("params")
            .field("objectGroup")
            .as_str()
            .unwrap_or("backtrace");
        Ok(
            value!({"result":OBJECTS.with_borrow_mut(|o|o.remote(&(*iso).heap,owner,context,group,result))}),
        )
    }
}
