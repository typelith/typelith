#![forbid(unsafe_code)]

use serde_json::{json, Value};
use std::io::{self, BufRead, Write};

#[cfg(any(target_os = "macos", test))]
fn run_pinch_steps(
    magnifications: impl IntoIterator<Item = f64>,
    mut wait: impl FnMut(),
    mut magnify: impl FnMut(f64, u32) -> Result<(), String>,
    mut move_mouse: impl FnMut() -> Result<(), String>,
) -> Result<(), String> {
    move_mouse()?;
    magnify(0., 1)?;
    let steps = magnifications.into_iter().try_for_each(|mag| {
        wait();
        magnify(mag, 2)
    });
    let end = magnify(0., 4);
    let tail = move_mouse();
    steps?;
    end?;
    tail
}

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use lapis_host::os_tester::{self as os, MouseAction};
    use serde::Deserialize;
    use std::time::{Duration, Instant};

    #[derive(Deserialize)]
    struct Target {
        pid: u32,
        win: u32,
        #[serde(default)]
        modifiers: u32,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    enum Phase {
        Began,
        Changed,
        Ended,
        Cancelled,
        Momentum,
        MomentumEnded,
    }

    impl Phase {
        fn fields(self, momentum: &mut bool) -> (u32, u32) {
            let fields = match self {
                Self::Began => (1, 0),
                Self::Changed => (2, 0),
                Self::Ended => (4, 0),
                Self::Cancelled => (8, 0),
                Self::Momentum => (0, if *momentum { 2 } else { 1 }),
                Self::MomentumEnded => (0, 3),
            };
            *momentum = matches!(self, Self::Momentum);
            fields
        }
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Step {
        dx: i32,
        dy: i32,
        phase: Phase,
        #[serde(default)]
        modifiers: u32,
        #[serde(default)]
        delay_ms: u64,
    }

    fn one() -> u32 {
        1
    }

    #[derive(Deserialize)]
    #[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase")]
    enum Command {
        Ping,
        Plain {
            blue: bool,
        },
        PinchAmount,
        Click {
            #[serde(flatten)]
            target: Target,
            x: f64,
            y: f64,
            #[serde(default)]
            button: u32,
            #[serde(default)]
            hold_ms: u64,
            #[serde(default = "one")]
            count: u32,
        },
        Drag {
            #[serde(flatten)]
            target: Target,
            from_x: f64,
            from_y: f64,
            to_x: f64,
            to_y: f64,
            steps: std::num::NonZeroU32,
            duration_ms: u64,
            #[serde(default)]
            button: u32,
        },
        Scroll {
            #[serde(flatten)]
            target: Target,
            x: f64,
            y: f64,
            steps: Vec<Step>,
        },
        Pinch {
            #[serde(flatten)]
            target: Target,
            x: f64,
            y: f64,
            magnifications: Vec<f64>,
            #[serde(default)]
            step_delay_ms: u64,
        },
        Key {
            #[serde(flatten)]
            target: Target,
            key_code: u16,
            down: bool,
            #[serde(default)]
            modifiers: u32,
        },
        TypeText {
            #[serde(flatten)]
            target: Target,
            text: String,
            #[serde(default)]
            delay_ms: u64,
        },
    }

    fn delay(ms: u64) {
        if ms != 0 {
            std::thread::sleep(Duration::from_millis(ms));
        }
    }

    struct Pacer {
        next: Instant,
    }
    impl Pacer {
        fn new() -> Self {
            Self {
                next: Instant::now(),
            }
        }
        fn wait(&mut self, ms: u64) {
            if ms == 0 {
                return;
            }
            self.next += Duration::from_millis(ms);
            let now = Instant::now();
            if self.next > now {
                let rem = self.next - now;
                if rem > Duration::from_micros(1500) {
                    std::thread::sleep(rem - Duration::from_micros(1000));
                }
                while Instant::now() < self.next {
                    std::hint::spin_loop();
                }
            }
        }
    }

    impl Target {
        fn mouse(&self, x: f64, y: f64, action: MouseAction, button: u32) -> Result<u64, String> {
            os::post_mouse(
                self.pid,
                self.win,
                x,
                y,
                action,
                button,
                u32::from(action != MouseAction::Move),
                self.modifiers,
            )
        }
    }

    pub fn execute(line: &str) -> Result<Value, String> {
        use Command::*;
        use MouseAction::*;
        match serde_json::from_str(line).map_err(|e| e.to_string())? {
            Ping => {
                return Ok(
                    json!({"ok":true,"preflight":os::preflight_access(),"screenLocked":os::screen_locked(),"presents":os::presents(),"nowNs":os::now_ns()}),
                )
            }
            Plain { blue } => return Ok(json!({"ok":true,"win":os::plain_window(blue)})),
            PinchAmount => return Ok(json!({"ok":true,"amount":os::pinch_amount()})),
            Click {
                target,
                x,
                y,
                button,
                hold_ms,
                count,
            } => {
                let (mut down, mut up) = (0, 0);
                for i in 1..=count.max(1) {
                    let post = |action| {
                        os::post_mouse(
                            target.pid,
                            target.win,
                            x,
                            y,
                            action,
                            button,
                            i,
                            target.modifiers,
                        )
                    };
                    let birth = post(Down)?;
                    if i == 1 {
                        down = birth;
                    }
                    delay(hold_ms);
                    up = post(Up)?;
                }
                return Ok(json!({"ok":true,"downBirthNs":down,"upBirthNs":up}));
            }
            Drag {
                target,
                from_x,
                from_y,
                to_x,
                to_y,
                steps,
                duration_ms,
                button,
            } => {
                target.mouse(from_x, from_y, Down, button)?;
                let start = Instant::now();
                let duration = Duration::from_millis(duration_ms);
                let moves = (1..=steps.get()).try_for_each(|i| {
                    let t = f64::from(i) / f64::from(steps.get());
                    std::thread::sleep(duration.mul_f64(t).saturating_sub(start.elapsed()));
                    target
                        .mouse(
                            from_x * (1. - t) + to_x * t,
                            from_y * (1. - t) + to_y * t,
                            Dragged,
                            button,
                        )
                        .map(|_| ())
                });
                target.mouse(to_x, to_y, Up, button)?;
                moves?;
            }
            Scroll {
                target,
                x,
                y,
                steps,
            } => {
                let mut momentum = false;
                let mut pacer = Pacer::new();
                for step in steps {
                    let (direct, inertia) = step.phase.fields(&mut momentum);
                    os::post_scroll_pixel(
                        target.pid,
                        target.win,
                        x,
                        y,
                        step.dx,
                        step.dy,
                        direct,
                        inertia,
                        step.modifiers,
                    )?;
                    pacer.wait(step.delay_ms);
                }
            }
            Pinch {
                target,
                x,
                y,
                magnifications,
                step_delay_ms,
            } => {
                let mut pacer = Pacer::new();
                run_pinch_steps(
                    magnifications,
                    || pacer.wait(step_delay_ms),
                    |mag, phase| {
                        os::post_magnify(target.pid, target.win, x, y, mag, phase, target.modifiers)
                            .map(|_| ())
                    },
                    || target.mouse(x, y, Move, 0).map(|_| ()),
                )?;
            }
            Key {
                target,
                key_code,
                down,
                modifiers,
            } => {
                os::post_key(target.pid, target.win, key_code, down, modifiers)?;
            }
            TypeText {
                target,
                text,
                delay_ms,
            } => {
                let mut pacer = Pacer::new();
                for (i, ch) in text.chars().enumerate() {
                    if i != 0 {
                        pacer.wait(delay_ms);
                    }
                    let mut buf = [0; 2];
                    let units = ch.encode_utf16(&mut buf);
                    for down in [true, false] {
                        os::post_unicode(target.pid, target.win, units, down, target.modifiers)?;
                    }
                }
            }
        }
        Ok(json!({"ok":true}))
    }

    #[test]
    fn command_defaults_and_modifiers() {
        let parse = |s| serde_json::from_str::<Command>(s).unwrap();
        assert!(matches!(
            parse(r#"{"op":"click","pid":1,"win":2,"x":0,"y":0}"#),
            Command::Click { count: 1, .. }
        ));
        assert!(matches!(
            parse(r#"{"op":"click","pid":1,"win":2,"x":0,"y":0,"count":3}"#),
            Command::Click { count: 3, .. }
        ));
        assert!(matches!(
            parse(r#"{"op":"key","pid":1,"win":2,"keyCode":0,"down":true,"modifiers":9}"#),
            Command::Key { modifiers: 9, .. }
        ));
        assert!(
            matches!(parse(r#"{"op":"typeText","pid":1,"win":2,"text":"文😀"}"#), Command::TypeText{text,delay_ms:0,..} if text.encode_utf16().count()==3)
        );
    }

    #[test]
    fn scroll_phases() {
        use Phase::*;
        let mut momentum = false;
        assert_eq!(
            [
                Began,
                Changed,
                Ended,
                Momentum,
                Momentum,
                MomentumEnded,
                Began,
                Cancelled
            ]
            .map(|phase| phase.fields(&mut momentum)),
            [
                (1, 0),
                (2, 0),
                (4, 0),
                (0, 1),
                (0, 2),
                (0, 3),
                (1, 0),
                (8, 0)
            ]
        );
    }
}

#[cfg(target_os = "macos")]
use mac::execute;
#[cfg(not(target_os = "macos"))]
fn execute(_: &str) -> Result<Value, String> {
    Err("OS injection requires macOS".into())
}

fn main() -> io::Result<()> {
    let mut out = io::stdout().lock();
    for line in io::stdin().lock().lines() {
        let response = execute(&line?).unwrap_or_else(|error| json!({"ok":false,"error":error}));
        writeln!(out, "{response}")?;
        out.flush()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::run_pinch_steps;

    #[test]
    fn pinch_sends_terminal_end_and_mouse_move_when_a_changed_step_fails() {
        let log = std::cell::RefCell::new(Vec::new());
        let err = run_pinch_steps(
            [0.1, 0.2, 0.3],
            || log.borrow_mut().push("wait".to_string()),
            |mag, phase| {
                log.borrow_mut().push(format!("mag:{phase}:{mag:.1}"));
                if phase == 2 && (mag - 0.2).abs() < 1e-9 {
                    return Err("step-2-failed".into());
                }
                Ok(())
            },
            || {
                log.borrow_mut().push("move".to_string());
                Ok(())
            },
        )
        .unwrap_err();
        assert_eq!(err, "step-2-failed");
        assert_eq!(
            log.into_inner(),
            vec!["move", "mag:1:0.0", "wait", "mag:2:0.1", "wait", "mag:2:0.2", "mag:4:0.0", "move"]
        );
    }
}
