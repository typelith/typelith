//! Safe reflection operations also used by exported async glue.
use super::*;
impl<'h> Scope<'h> {
    pub(crate) fn outcome(&self, status: Status, value: abi::Value) -> Result<Managed<'h, Any>> {
        if status == abi::STATUS_EXCEPTION {
            return Err(self.take_exception());
        }
        super::status(status)?;
        Ok(self.wrap(value))
    }
    pub fn global(&mut self, name: &str) -> Result<Managed<'h, Any>> {
        self.state.heap()?;
        let name = String::new(self, name)?;
        let value = unsafe { abi::lithrt_reflect_global(self.state.iso, ptr(name.root.value)) };
        if value == abi::VAL_UNDEFINED {
            return Err(Error::Integration("stdlib reflected global is missing"));
        }
        Ok(self.wrap(value))
    }
    pub fn has<T: Object>(&self, object: &Managed<'_, T>, name: &str) -> Result<bool> {
        self.check(object)?;
        let name = String::new(self, name)?;
        Ok(unsafe { abi::lithrt_reflect_has(self.state.iso, object.root.value, ptr(name.root.value)) })
    }
    pub fn get<T: Object>(
        &mut self,
        object: &Managed<'_, T>,
        name: &str,
    ) -> Result<Managed<'h, Any>> {
        self.check(object)?;
        let name = String::new(self, name)?;
        let mut out = abi::VAL_UNDEFINED;
        let status = unsafe {
            abi::lithrt_reflect_get(
                self.state.iso,
                object.root.value,
                ptr(name.root.value),
                &mut out,
            )
        };
        self.outcome(status, out)
    }
    pub fn call_method<T: Object>(
        &mut self,
        object: &Managed<'_, T>,
        name: &str,
        args: &[Managed<'_, Any>],
    ) -> Result<Managed<'h, Any>> {
        self.check(object)?;
        for arg in args {
            self.check(arg)?;
        }
        let name = String::new(self, name)?;
        let raw: Vec<_> = args.iter().map(|arg| arg.root.value).collect();
        let mut out = abi::VAL_UNDEFINED;
        let status = unsafe {
            abi::lithrt_reflect_call(
                self.state.iso,
                object.root.value,
                ptr(name.root.value),
                raw.as_ptr(),
                length(raw.len())?,
                &mut out,
            )
        };
        self.outcome(status, out)
    }
    pub fn invoke_value(
        &mut self,
        function: &Managed<'_, Any>,
        args: &[Managed<'_, Any>],
    ) -> Result<Managed<'h, Any>> {
        self.check(function)?;
        if !unsafe { abi::lithrt_value_is_function(self.state.heap()?, function.root.value) } {
            return Err(Error::Type {
                expected: "Function",
                actual: "non-callable".into(),
            });
        }
        for arg in args {
            self.check(arg)?;
        }
        let raw: Vec<_> = args.iter().map(|arg| arg.root.value).collect();
        let mut out = abi::VAL_UNDEFINED;
        let status = unsafe {
            abi::lithrt_call(
                self.state.iso,
                ptr(function.root.value),
                raw.as_ptr(),
                length(raw.len())?,
                &mut out,
            )
        };
        self.outcome(status, out)
    }
}
