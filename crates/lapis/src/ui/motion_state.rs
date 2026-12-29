//! Session-owned reduced-motion preferences. No managed references.
#[derive(Clone, Default)]
pub struct ReducedMotionPreference {
    user_on: bool,
}
impl ReducedMotionPreference {
    pub fn set_user(&mut self, on: bool) -> bool {
        self.user_on = on;
        self.effective()
    }
    pub fn effective(&self) -> bool {
        self.user_on
    }
}
