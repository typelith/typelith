use crate::telemetry::{Baseline, Telemetry};
use lapis_host::os_tester as os;
use lith_inspector::{Fields, Value, dev, value};
use std::{sync::atomic::Ordering::Relaxed, time::Duration};

pub(super) fn command(t: &Telemetry, c: &dev::Command<'_>) -> Result<Value, String> {
    let session = t.session.load(Relaxed);
    match c.method {
        "Lith.osWindow" => {
            let w = os::window_info(session).ok_or("Window unavailable")?;
            let f = os::presentation_facts();
            Ok(
                value!({"pid":w.pid,"windowNumber":w.window_number,"contentX":w.content_x,"contentY":w.content_y,
                "contentW":w.content_w,"contentH":w.content_h,"screenH":w.screen_h,"backingScale":w.backing_scale,
                "visible":w.visible,"targetFps":w.target_fps,
                "displayTicks":f.ticks,"commandsCompleted":f.completed,"commandsFailed":f.failed,
                "device":f.device,"commandError":f.error}),
            )
        }
        "Lith.osTelemetry" => Ok(t.snapshot(c.params.field("reset").as_bool().unwrap_or(false))),
        "Lith.osOcclusion" => {
            let visible = os::set_window_occluded(
                session,
                c.params
                    .field("occluded")
                    .as_bool()
                    .ok_or("Expected occluded")?,
            )?;
            Ok(value!({"ok":true,"visible":visible}))
        }
        "Lith.osMeasure" => {
            let ms = c
                .params
                .field("durationMs")
                .as_f64()
                .ok_or("Expected durationMs")?;
            let duration =
                Duration::try_from_secs_f64(ms / 1000.).map_err(|_| "Invalid durationMs")?;
            let sink = dev::sink().ok_or("Missing inspector connection")?;
            let owner = c.owner.to_owned();
            let id = c.id;
            std::thread::Builder::new()
                .name("os-measure".into())
                .spawn(move || {
                    let start = Baseline::latch();
                    std::thread::sleep(duration);
                    let end = Baseline::latch();
                    let result = deltas(start, end);
                    let _ = sink.send(dev::Event::new(
                        Some(&owner),
                        "Lith.osMeasured",
                        value!({"id":id,"result":result}),
                    ));
                })
                .map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        _ => Err("Unknown OS command".into()),
    }
}
fn deltas(a: Baseline, b: Baseline) -> Value {
    value!({"durationMs":b.time.saturating_sub(a.time) as f64/1e6,
        "framesPresented":b.gpu.frames_presented.saturating_sub(a.gpu.frames_presented),
        "framesDropped":b.gpu.frames_dropped.saturating_sub(a.gpu.frames_dropped),
        "drawableAttempts":b.gpu.drawable_attempts.saturating_sub(a.gpu.drawable_attempts),
        "drawablesAcquired":b.gpu.drawables_acquired.saturating_sub(a.gpu.drawables_acquired),
        "inspectPollFull":b.full.saturating_sub(a.full),"inspectStrDecode":b.decode.saturating_sub(a.decode),
        "cpuPercent":b.percent(a)})
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, mpsc};

    struct Replies(mpsc::Sender<dev::Event<'static>>);
    impl dev::EventSink for Replies {
        fn send(&self, event: dev::Event<'static>) -> Result<(), dev::RpcError> {
            self.0.send(event).unwrap();
            Ok(())
        }
    }

    #[test]
    fn measurement_replies_once_on_the_original_ticket() {
        let (tx, rx) = mpsc::channel();
        let previous = dev::sink();
        dev::set_sink(Some(Arc::new(Replies(tx))));
        let request = dev::Command {
            owner: "control",
            id: 71,
            method: "Lith.osMeasure",
            params: value!({"durationMs":1}),
        };
        let reply = command(&Telemetry::default(), &request);
        dev::set_sink(previous);
        assert!(reply.unwrap().is_null());
        let event = rx.recv_timeout(Duration::from_secs(2)).unwrap();
        assert_eq!(event.method, "Lith.osMeasured");
        assert_eq!(event.params.field("id").as_u64(), Some(71));
        let result = event.params.field("result");
        for name in [
            "durationMs",
            "framesPresented",
            "framesDropped",
            "drawableAttempts",
            "drawablesAcquired",
            "inspectPollFull",
            "inspectStrDecode",
            "cpuPercent",
        ] {
            assert!(result.field(name).as_f64().unwrap().is_finite());
        }
        assert!(rx.recv().is_err());
    }
}
