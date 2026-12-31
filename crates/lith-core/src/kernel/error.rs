//! System failures can cross a worker thread. Only the receiving isolate allocates JS objects.
use super::*;

#[derive(Debug, Clone)]
pub struct SysError {
    pub code: &'static str,
    pub errno: Option<i32>,
    pub syscall: &'static str,
    pub path: Option<std::string::String>,
    /// The destination of an operation on two paths.
    pub dest: Option<std::string::String>,
    pub message: std::string::String,
}

impl SysError {
    pub fn new(code: &'static str, syscall: &'static str, message: impl Into<std::string::String>) -> Self {
        Self { code, syscall, message: message.into(), path: None, dest: None, errno: None }
    }
}

impl From<SysError> for Error {
    fn from(error: SysError) -> Self {
        Self::System(Box::new(error))
    }
}

impl Error {
    fn native_name(&self) -> &'static str {
        match self {
            Self::Type { .. } => "TypeError",
            Self::System(e) if matches!(e.code, "E_INVALID_PATH" | "ERR_INVALID_ARG_TYPE"
                | "ERR_INVALID_FILE_URL_PATH" | "ERR_INVALID_FILE_URL_HOST") => "TypeError",
            Self::System(e) if e.code == "ERR_OUT_OF_RANGE" || e.code == "ERR_BUFFER_TOO_LARGE" => "RangeError",
            Self::Status(abi::STATUS_OVERFLOW) => "RangeError",
            Self::Cancelled | Self::Status(abi::STATUS_CANCELLED) => "AbortError",
            _ => "Error",
        }
    }

    /// Preserve thrown values. Minimal embeddings without std get the same fields on a record.
    pub fn into_value<'h>(self, scope: &mut Scope<'h>) -> Result<Managed<'h, Any>> {
        if let Self::Exception(value) = self { return value.get(scope); }
        if let Self::Thrown(value) = self { return value.into_value(scope); }
        let name = self.native_name();
        let message = String::new(scope, &self.to_string())?.erase();
        let name = String::new(scope, name)?.erase();
        let args = [message, name, scope.immediate(Immediate::Undefined)];
        let mut fields = Vec::new();
        if let Self::System(e) = self {
            // own properties in the order of Node
            if let Some(errno) = e.errno { fields.push(("errno", ValueCodec::encode(errno, scope)?)); }
            fields.push(("code", String::new(scope, e.code)?.erase()));
            fields.push(("syscall", String::new(scope, e.syscall)?.erase()));
            if let Some(path) = e.path { fields.push(("path", String::new(scope, &path)?.erase())); }
            if let Some(dest) = e.dest { fields.push(("dest", String::new(scope, &dest)?.erase())); }
        }
        native_error(scope, args, fields)
    }
}

/// The reflected factory owns class selection. In a minimal embedding expose
/// the same fields as own properties of a record.
pub(super) fn native_error<'h>(
    scope: &mut Scope<'h>,
    args: [Managed<'h, Any>; 3],
    mut fields: Vec<(&str, Managed<'h, Any>)>,
) -> Result<Managed<'h, Any>> {
    let heap = scope.state.heap()?;
    let error = match scope.global("Error") {
        Ok(factory) => scope.call_method(&factory, "@\u{2}fromNative", &args)?,
        Err(Error::Integration(_)) => {
            fields.extend(["message", "name", "code"].into_iter().zip(args)
                .filter(|(_, v)| v.root.value != abi::VAL_UNDEFINED));
            // SAFETY: the entered scope immediately pins the fresh record.
            scope.allocated(unsafe { abi::lithrt_table_new(heap, abi::TYPE_RECORD, 0) })?
        }
        Err(error) => return Err(error),
    };
    for (key, value) in fields {
        let key = String::new(scope, key)?;
        // SAFETY: all three values are rooted. ext_set retains its own
        // references and never calls JS setters.
        if !unsafe { abi::lithrt_object_ext_set(heap, error.root.value, ptr(key.root.value), value.root.value) } {
            return Err(Error::Status(abi::STATUS_OUT_OF_MEMORY));
        }
    }
    Ok(error)
}

#[test]
fn invalid_path_keeps_native_code() {
    let error = Error::from(SysError::new("E_INVALID_PATH", "open", "invalid path"));
    assert!(matches!(error, Error::System(e) if e.code == "E_INVALID_PATH"));
}

#[test]
fn native_error_classes() {
    assert_eq!(Error::Cancelled.native_name(), "AbortError");
    assert_eq!(Error::Status(abi::STATUS_OVERFLOW).native_name(), "RangeError");
    assert_eq!(Error::Status(abi::STATUS_CANCELLED).native_name(), "AbortError");
    assert_eq!(Error::from(SysError::new("E_INVALID_PATH", "open", "")).native_name(), "TypeError");
}
