//! Pointer samples are in points and milliseconds. Fit touch motion in the
//! sample clock (including coalesced samples), never the render frame clock.
const N: usize = 20;
const WINDOW_MS: f64 = 100.;
const TAU_MS: f64 = 30.;
const MIN_SPAN_MS: f64 = 8.;
const MAX_SPEED: f64 = 16_000.; // points/s, per axis

#[derive(Clone, Copy, Default, Debug)]
struct Sample {
    t: f64,
    p: [f64; 2],
}

#[derive(Debug)]
pub(super) struct Fit {
    samples: [Sample; N],
    last: usize,
    len: usize,
    observed: f64,
}

impl Fit {
    pub fn new(t: f64, p: [f64; 2]) -> Self {
        let mut samples = [Sample::default(); N];
        samples[0] = Sample { t, p };
        Self { samples, last: 0, len: 1, observed: t }
    }

    pub fn push(&mut self, t: f64, p: [f64; 2]) {
        if !t.is_finite() || t <= self.observed || !p.iter().all(|v| v.is_finite()) {
            return;
        }
        self.observed = t;
        // An Up at rest should age the previous estimate, not add another
        // point that flattens the slope when the finger has barely paused.
        if self.samples[self.last].p == p {
            return;
        }
        self.last = (self.last + 1) % N;
        self.samples[self.last] = Sample { t, p };
        self.len = (self.len + 1).min(N);
    }

    pub fn release(&self, time: f64) -> [f64; 2] {
        let last = self.samples[self.last];
        let pause = time - last.t;
        if !pause.is_finite() || pause >= WINDOW_MS {
            return [0.; 2];
        }
        // Incremental weighted covariance centered on the running mean.
        // Subtracting the latest timestamp first avoids losing precision on
        // long-running hosts. Weights are shared by the two axes.
        let (mut weight, mut mean_t, mut variance, mut span) = (0., 0., 0., 0.);
        let mut mean_p = [0.; 2];
        let mut covariance = [0.; 2];
        for i in 0..self.len {
            let sample = self.samples[(self.last + N - i) % N];
            let dt = sample.t - last.t;
            if dt < -WINDOW_MS {
                break;
            }
            span = -dt;
            let w = libm::exp(dt / TAU_MS);
            weight += w;
            let delta = dt - mean_t;
            mean_t += w / weight * delta;
            variance += w * delta * (dt - mean_t);
            for k in 0..2 {
                mean_p[k] += w / weight * (sample.p[k] - mean_p[k]);
                covariance[k] += w * delta * (sample.p[k] - mean_p[k]);
            }
        }
        if span < MIN_SPAN_MS || variance <= 0. {
            return [0.; 2];
        }
        let age = ((pause - 40.) / (WINDOW_MS - 40.)).clamp(0., 1.);
        let gain = 1. - age * age * (3. - 2. * age);
        covariance.map(|c| (1000. * c / variance).clamp(-MAX_SPEED, MAX_SPEED) * gain)
    }
}

/// Mouse drag has no coalesced touch stream. Preserve its exponential
/// response separately from the touch fit.
pub(super) enum Velocity {
    Touch(Box<Fit>),
    Mouse { t: f64, speed: [f64; 2] },
}

impl Velocity {
    pub fn push(&mut self, time: f64, prev: [f64; 2], p: [f64; 2]) {
        match self {
            Self::Touch(fit) => fit.push(time, p),
            Self::Mouse { t, speed } => {
                let dt = time - *t;
                if dt > 0. && prev != p {
                    for k in 0..2 {
                        let inst = (p[k] - prev[k]) * 1000. / dt;
                        speed[k] = if dt > WINDOW_MS { inst } else { 0.8 * inst + 0.2 * speed[k] };
                    }
                    *t = time;
                }
            }
        }
    }

    pub fn release(&self, time: f64) -> [f64; 2] {
        match self {
            Self::Touch(fit) => fit.release(time),
            Self::Mouse { t, speed } if time - t <= WINDOW_MS => *speed,
            _ => [0.; 2],
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn terminal_pause_and_window() {
        let mut f = Fit::new(0., [0.; 2]);
        f.push(7., [7., -14.]);
        assert_eq!(f.release(7.), [0.; 2]);
        f.push(8., [8., -16.]);
        f.push(8., [800., 500.]);
        f.push(2., [-300., 400.]);
        for (t, gain) in [(8., 1.), (12., 1.), (48., 1.), (78., 0.5), (108., 0.)] {
            f.push(t, [8., -16.]);
            let [x, y] = f.release(t);
            assert!((x - gain * 1000.).abs() < 1e-8 && (y + gain * 2000.).abs() < 1e-8);
        }
        f.push(109., [100., 20.]);
        assert_eq!(f.release(109.), [0.; 2]);
    }

    #[test]
    fn last_twenty_only_and_speed_cap() {
        let mut f = Fit::new(0., [10_000., 0.]);
        for i in 1..=20 {
            let t = 2. * f64::from(i);
            f.push(t, [t, -100. * t]);
        }
        let [x, y] = f.release(40.);
        assert!((x - 1000.).abs() < 1e-8);
        assert_eq!(y, -MAX_SPEED);
    }
}
