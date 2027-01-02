//! Handshake between Window::open (T1) and SurfaceHolder (Main), in either
//! order. Each Java view owns one Arc until surfaceDestroyed. A callback
//! upgrades only that view's weak endpoint, even in a nested Looper turn.
use super::{jobject, Arc, Env, Ime, Mutex, Ordering, Weak};

#[derive(Default)]
pub(crate) struct Binding {
    view: Weak<View>,
    window: Weak<Ime>,
}

pub(crate) struct View {
    object: usize,
    window: Mutex<Weak<Ime>>,
}

impl Binding {
    pub(crate) fn owns(&self, ptr: i64) -> bool {
        ptr != 0 && self.view.as_ptr() as i64 == ptr
    }

    pub(crate) fn current_ptr(&self) -> i64 {
        if self.view.strong_count() == 0 {
            0
        } else {
            self.view.as_ptr() as i64
        }
    }

    pub(crate) fn detach(&mut self, ptr: i64) -> bool {
        if !self.owns(ptr) {
            return false;
        }
        self.view = Weak::new();
        true
    }

    pub(crate) fn open(&mut self, i: &Arc<Ime>) {
        self.window = Arc::downgrade(i);
        if let Some(v) = self.view.upgrade() {
            Self::connect(&v, i);
        }
    }

    fn connect(v: &Arc<View>, i: &Arc<Ime>) {
        *v.window.lock() = Arc::downgrade(i);
        *i.view.lock() = Arc::downgrade(v);
        *i.sync.lock() = Default::default();
    }

    pub(crate) fn attach(&mut self, view: Arc<View>) -> i64 {
        if let Some(old) = self.view.upgrade() {
            *old.window.lock() = Weak::new();
        }
        self.view = Arc::downgrade(&view);
        if let Some(i) = self.window.upgrade().filter(|i| !i.closed.load(Ordering::Acquire)) {
            Self::connect(&view, &i);
        }
        Arc::into_raw(view) as i64
    }
}

impl View {
    // Called from Main with the live SurfaceView reference. Never hold
    // the binding lock over JNI.
    pub(crate) unsafe fn retain(env: Env, view: jobject) -> Option<Arc<Self>> {
        // SAFETY: caller passes a live `env` and live `SurfaceView` reference on Main.
        let object = unsafe { env.new_global(view) };
        (!object.is_null()).then(|| Arc::new(Self { object: object as usize, window: Mutex::default() }))
    }

    // SurfaceHolder clears its handle before transferring its reference back.
    // Main is the only reader of object and also performs this release.
    pub(crate) unsafe fn release(env: Env, ptr: i64) {
        if ptr != 0 {
            // SAFETY: `ptr` came from `Arc::into_raw` in `Binding::attach` and `v.object` is its owned global reference.
            let v = unsafe { Arc::from_raw(ptr as *const Self) };
            *v.window.lock() = Weak::new();
            unsafe { env.delete_global(v.object as jobject) };
        }
    }

    pub(super) fn object(&self, i: &Ime) -> Option<jobject> {
        let owner = self.window.lock();
        std::ptr::eq(owner.as_ptr(), i).then_some(self.object as jobject)
    }
}

/// The private firmware natives run on Main between attach and release.
/// A closed connection passes zero. No borrowed view survives a JNI call.
pub(in crate::android) fn resolve(ptr: i64) -> Option<Arc<Ime>> {
    let v = unsafe { (ptr as *const View).as_ref() }?;
    v.window.lock().upgrade().filter(|i| !i.closed.load(Ordering::Acquire))
}
