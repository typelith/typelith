//! Compiled padding modes are distinct from inline style units.
use super::style::{SV_COUNT, SV_MODES};
use crate::wire::BoxFlag;

pub(crate) const SAFE: u8 = 10;
pub(crate) const KEYBOARD: u8 = 11;
pub(crate) const SV_SAFE: u32 = 20;
pub(crate) const SV_KEYBOARD: u32 = 21;
pub(crate) const AVOIDANCE: u32 = 200;

pub(crate) fn valid_style(prop: u32, mode: u32, v: f64) -> bool {
    match (prop, mode) {
        (AVOIDANCE, 0 | 1) => matches!(v, 0. | 1. | 2.),
        (17..=20, SV_SAFE) | (19, SV_KEYBOARD) => v.is_finite(),
        _ => prop < SV_COUNT && mode < SV_MODES,
    }
}

#[derive(Clone, Copy, Default, Debug, PartialEq)]
pub(crate) struct Insets {
    pub safe: [f32; 4],
    pub keyboard: f32,
}

#[derive(Clone, Copy)]
pub(crate) enum EnvironmentLength {
    SafeArea { edge: usize, extra_pt: f64 },
    KeyboardLayoutBottom { extra_pt: f64 },
}
impl EnvironmentLength {
    pub fn decode(edge: usize, mode: u8, extra_pt: f64) -> Option<Self> {
        match mode {
            SAFE => Some(Self::SafeArea { edge, extra_pt }),
            KEYBOARD if edge == 2 => Some(Self::KeyboardLayoutBottom { extra_pt }),
            _ => None,
        }
    }
    pub fn resolve(self, env: Insets) -> f64 {
        match self {
            Self::SafeArea { edge, extra_pt } => extra_pt + f64::from(env.safe[edge]),
            Self::KeyboardLayoutBottom { extra_pt } => extra_pt + f64::from(env.safe[2].max(env.keyboard)),
        }
    }
}

#[derive(Clone, Copy, Default, Debug, PartialEq)]
pub enum Avoidance {
    #[default]
    None,
    Dock,
    Scroll,
}
impl Avoidance {
    pub fn from_value(value: f64) -> Self {
        match value as u8 { 1 => Self::Dock, 2 => Self::Scroll, _ => Self::None }
    }
    pub fn flags(self) -> u32 {
        match self {
            Self::Dock => BoxFlag::KeyboardDock,
            Self::Scroll => BoxFlag::KeyboardScroll,
            Self::None => 0,
        }
    }
}
