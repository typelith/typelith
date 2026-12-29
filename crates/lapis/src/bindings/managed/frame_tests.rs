//! What reaches T0 from the managed object, and when: a frame the queue has no room for, writes made outside a frame, derived values.
use super::LapisCompositor;
use crate::{bindings::compositor::Session, transport::Config, wire::*};
use std::sync::{atomic::{AtomicUsize, Ordering}, Arc};

#[cfg(feature = "text-harfrust")]
#[test]
fn application_language_reaches_existing_fonts() {
    use crate::{font_assets, testfont::{named, ttc}, text_harfrust::{self, Engine}};
    // The process owns both the language and the one-shot font installation.
    if std::env::var_os("LAPIS_LANGUAGE_TEST").is_none() {
        let child = std::process::Command::new(std::env::current_exe().unwrap())
            .env("LAPIS_LANGUAGE_TEST", "1").env("LC_ALL", "zh_TW.UTF-8")
            .arg("application_language_reaches_existing_fonts").status().unwrap();
        assert!(child.success());
        return;
    }
    let a = LapisCompositor::new();
    let b = LapisCompositor::new();
    a.set_language("ja");
    assert_eq!(b.system_language(), "ja");
    let data = ttc(&[named("Test SC", "。", 1000), named("Test TC", "。", 700), named("Test JP", "。", 900)]);
    assert!(text_harfrust::install(Engine::with_fonts(data, None, &[])), "no font scan on set_language");
    let font = text_harfrust::global(|e| e.font("", 400, false, 0));
    let width = || text_harfrust::global(|e| e.shape(font, 10., &['。' as u16]).adv[0]);
    text_harfrust::set_locale("zh-TW");
    assert_eq!(width(), 9., "a system change cannot replace the Japanese interface");
    assert!(a.host.take_fonts_changed());
    let before = font_assets::epoch();
    a.set_language("zh-CN");
    b.set_language("zh-CN");
    assert!(a.host.take_fonts_changed() && b.host.take_fonts_changed());
    assert!(font_assets::epoch() > before);
    assert_eq!(width(), 10., "the same font id now gives the Simplified full stop");
    a.set_language("en");
    assert_eq!(b.system_language(), "en");
    text_harfrust::set_locale("zh-TW");
    assert_eq!(width(), 7.);
    text_harfrust::set_locale("ja");
    assert_eq!(width(), 9.);
    a.set_language("zh--TW");
    text_harfrust::set_locale("ja");
    assert_eq!(width(), 9., "an invalid app tag does not select a Chinese face");
    a.set_language("");
    assert_eq!(b.system_language(), "", "no window");
    #[cfg(target_os = "linux")]
    assert_eq!(width(), 7., "clearing the app language restores LC_ALL");
}

fn host(ring_bytes: u32) -> LapisCompositor {
    let mut host = LapisCompositor::new();
    let config = Config { width: 16, height: 16, max_slots: 64, ring_bytes, ..Config::default() };
    let mut session = Session::prepare_for(config, host.host.clone()).unwrap();
    session.begin().unwrap();
    host.session = Some(session);
    host
}
/// Counts the wakes of the host's session, as a window's clock hears them.
fn wakes(host: &LapisCompositor) -> Arc<AtomicUsize> {
    let count = Arc::new(AtomicUsize::new(0));
    let counter = count.clone();
    host.host.set_wake(Some(Arc::new(move || { counter.fetch_add(1, Ordering::SeqCst); })));
    count
}

/// The frame before still waits for T0: the next one is kept whole and goes once there is room, exactly once.
#[test]
fn a_frame_without_room_is_kept_and_sent_later() {
    let _serial = crate::SESSION_TEST_LOCK.lock();
    let mut host = host(1024);
    let root = host.ui.create_element(1);
    let child = host.ui.create_element(1);
    host.ui.insert(root, child, 0);
    host.ui.set_style_value(root, 35, 1, 1.);
    host.ui.set_style_value(child, 1, 1, 150.);
    let node = root as f64;
    host.begin_scene(node).unwrap();
    let value = host.value_create(0., 0.).unwrap();
    for i in 0..100 { host.value_set(value, f64::from(i), false); }
    host.ui.layout(root, 16., 16.);
    host.generate_scene().unwrap();
    assert_eq!(host.commit(), Ok(1.), "larger than the queue, which is empty");
    host.ui.set_style_value(child, 0, 1, 8.);
    host.ui.layout(root, 16., 16.);
    host.generate_scene().unwrap();
    let asked = wakes(&host);
    assert_eq!(host.commit(), Ok(-1.), "no room yet");
    assert_eq!(asked.load(Ordering::SeqCst), 1, "T0 is asked for the frame that makes room");
    host.value_set(value, 7., false);
    host.scroll_to(node, 0., 100., 2., false, false);
    assert_eq!(host.commit(), Ok(-1.));
    host.step(16.).unwrap();
    assert_eq!(host.value_get(value, 0.), 7., "a write made meanwhile is still the newest");
    assert_eq!(host.commit(), Ok(2.));
    host.step(16.).unwrap();
    assert_eq!(host.value_get(value, 0.), 7.);
    let row = host.transport().unwrap().presented(crate::ui::scene::group_id(child as u32)).unwrap();
    assert_eq!(row.w, 8.);
    assert_eq!(host.scroll_value(node, 1.), 100.);
    host.generate_scene().unwrap();
    assert_eq!(host.commit(), Ok(3.), "the later scroll goes in its own frame");
    host.step(16.).unwrap();
    assert_eq!(host.scroll_pos(node, 1.), 100.);
    host.generate_scene().unwrap();
    assert_eq!(host.commit(), Ok(3.), "nothing is left to send");
    host.shut_down();
}

#[test]
fn a_new_binding_does_not_move_hits_before_its_scene_goes_out() {
    let _serial = crate::SESSION_TEST_LOCK.lock();
    let mut host = host(1 << 16);
    let root = host.ui.create_element(1);
    let button = host.ui.create_element(1);
    host.ui.insert(root, button, 0);
    for size in [0, 1] {
        host.ui.set_style_value(root, size, 1, 16.);
        host.ui.set_style_value(button, size, 1, 4.);
    }
    host.begin_scene(root as f64).unwrap();
    let a = host.value_create(6., 0.).unwrap();
    let b = host.value_create(12., 0.).unwrap();
    host.ui.layout(root, 16., 16.);
    host.generate_scene().unwrap();
    host.commit().unwrap();
    host.step(16.).unwrap();
    let hit = |host: &LapisCompositor, x| host.scene_hit_test(root as f64, x, 2.) as i64;
    for (value, old, new) in [(a, 2., 8.), (b, 8., 14.), (0., 14., 2.)] {
        host.value_bind_node(button as f64, f64::from(Prop::X), value);
        assert_eq!(hit(&host, old), button);
        host.generate_scene().unwrap();
        host.commit().unwrap();
        host.step(16.).unwrap();
        assert_eq!([hit(&host, old), hit(&host, new)], [root, button]);
    }
    host.shut_down();
}

#[test]
fn scroll_limit_uses_the_viewport_above_the_keyboard() {
    let _serial = crate::SESSION_TEST_LOCK.lock();
    let mut host = host(1 << 16);
    let root = host.ui.create_element(1);
    let child = host.ui.create_element(1);
    host.ui.insert(root, child, 0);
    host.ui.set_style_value(root, 35, 1, 1.);
    host.ui.set_style_value(root, crate::ui::environment::AVOIDANCE, 1, 2.);
    host.ui.set_style_value(child, 1, 1, 800.);
    host.ui.layout(root, 390., 800.);
    assert_eq!(host.scroll_limit(root as f64, 1.), 0.);
    let side = host.transport().unwrap().side();
    let id = crate::ui::scene::group_id(root as u32);
    side.begin_publish();
    side.publish_row(id & 0xffffff, &Presented { id, flags: 1, h: 996., scaleY: 2., ..Default::default() });
    side.end_publish(1);
    assert_eq!(host.scroll_limit(root as f64, 1.), 302.);
    host.shut_down();
}

/// A timer that only writes a value: nothing else tells an idle window that there is something to send.
#[test]
fn a_write_outside_a_frame_wakes_its_session() {
    let _serial = crate::SESSION_TEST_LOCK.lock();
    let mut host = host(1 << 16);
    let root = host.ui.create_element(1);
    let node = root as f64;
    host.begin_scene(node).unwrap();
    host.ui.layout(root, 16., 16.);
    host.generate_scene().unwrap();
    let a = host.value_create(1., 0.).unwrap();
    let b = host.value_create(1., 0.).unwrap();
    let keys = vec![0., 0., 0., 0., 1., 1., 1., 5., 0., 0., 1., 1.];
    let mut writes: Vec<(&str, Box<dyn FnMut(&mut LapisCompositor)>)> = vec![
        ("set", Box::new(move |h| h.value_set(a, 2., true))),
        ("animate", Box::new(move |h| h.value_animate(a, 0., 0., 9., 0., 0.).unwrap())),
        ("keyframes", Box::new(move |h| h.value_keyframes(a, 10., 1., 0., 0., keys.clone()).unwrap())),
        ("stop", Box::new(move |h| h.value_stop(a).unwrap())),
        ("subscribe", Box::new(move |h| h.value_subscribe(a, true).unwrap())),
        ("create", Box::new(|h| { h.value_create(3., 0.).unwrap(); })),
        ("builtin", Box::new(move |h| { h.value_builtin(f64::from(BuiltinOp::Velocity), a, 0., 0., 0.).unwrap(); })),
        ("bind", Box::new(move |h| h.value_bind_node(node, f64::from(Prop::X), a))),
        ("gesture", Box::new(move |h| { h.gesture_bind(node, 0., 0., 0., 0., vec![], vec![]).unwrap(); })),
        ("scroll into view", Box::new(move |h| h.scroll_into_view(node, 0., 3., false))),
        ("release", Box::new(move |h| h.value_release(b).unwrap())),
    ];
    for (name, write) in &mut writes {
        if host.pending_scene.is_none() { host.generate_scene().unwrap(); }
        host.commit().unwrap();
        host.step(16.).unwrap();
        host.host.take_frame_request();
        let woken = wakes(&host);
        write(&mut host);
        assert_eq!(woken.load(Ordering::SeqCst), 1, "{name}");
        write(&mut host);
        assert_eq!(woken.load(Ordering::SeqCst), 1, "{name}: one frame sends all of them");
    }
    host.shut_down();
}

/// Programs of one text that differ only in how many inputs they take are two programs, whichever comes first.
#[test]
fn programs_are_told_apart_by_their_inputs() {
    let _serial = crate::SESSION_TEST_LOCK.lock();
    // (t) => t and (t, _u) => t.
    let program = |inputs: f64| vec![f64::from(VM_MAGIC), inputs, 1., inputs, 0., 1., f64::from(VmOp::Out), 0.];
    for (first, frames) in [(1, false), (2, false), (1, true), (2, true)] {
        let mut host = host(1 << 16);
        let x = [host.value_create(1., 0.).unwrap(), host.value_create(1., 0.).unwrap()];
        let mut derived = vec![];
        for n in [first, 3 - first, first] {
            derived.extend(host.value_derive(program(n as f64), x[..n].to_vec()).unwrap());
            if frames { host.commit().unwrap(); host.step(16.).unwrap(); }
        }
        assert_eq!(host.mv.programs.len(), 2, "the same program is sent once");
        host.commit().unwrap();
        host.step(16.).unwrap();
        host.value_set(x[0], 5., false);
        host.commit().unwrap();
        host.step(16.).unwrap();
        assert_eq!(derived.iter().map(|&v| host.value_get(v, 0.)).collect::<Vec<_>>(), [5.; 3], "first {first}, frames {frames}");
        for v in derived { host.value_release(v).unwrap(); }
        assert_eq!(host.mv.programs.len(), 0);
        host.shut_down();
    }
}

/// A derivation that asks for more values than are left takes none of them, and works once there are enough.
#[test]
fn a_derivation_without_enough_values_leaves_nothing_behind() {
    let _serial = crate::SESSION_TEST_LOCK.lock();
    let twice = vec![f64::from(VM_MAGIC), 1., 2., 1., 0., 2., f64::from(VmOp::Out), 0., f64::from(VmOp::Out + 256), 0.];
    for left in 0..3 {
        let mut host = host(1 << 20);
        let frame = |host: &mut LapisCompositor| { host.commit().unwrap(); host.step(16.).unwrap(); };
        let mut values = vec![];
        while let Ok(v) = host.value_create(1., 0.) { values.push(v); }
        frame(&mut host);
        for _ in 0..left { host.value_release(values.pop().unwrap()).unwrap(); }
        frame(&mut host);
        let mut derived = host.value_derive(twice.clone(), vec![values[0]]);
        frame(&mut host);
        if left < 2 {
            assert!(derived.unwrap_err().contains("too many motion values"));
            for _ in 0..left { values.push(host.value_create(1., 0.).expect("a value was left")); }
            assert!(host.value_create(1., 0.).is_err());
            for _ in 0..2 { host.value_release(values.pop().unwrap()).unwrap(); }
            frame(&mut host);
            derived = host.value_derive(twice.clone(), vec![values[0]]);
            frame(&mut host);
        }
        host.value_set(values[0], 5., false);
        frame(&mut host);
        let derived = derived.unwrap();
        assert_eq!(derived.iter().map(|&v| host.value_get(v, 0.)).collect::<Vec<_>>(), [5.; 2], "{left} left");
        for v in derived { host.value_release(v).unwrap(); }
        assert_eq!(host.mv.programs.len(), 0);
        host.shut_down();
    }
}

/// A slot goes round its 256 short generations between two frames of T0: the new node there shares the short id of the first, and nothing
/// of what that one presented is the new one's.
#[test]
fn a_node_does_not_read_what_another_in_its_slot_presented() {
    let _serial = crate::SESSION_TEST_LOCK.lock();
    let mut host = host(1 << 16);
    let root = host.ui.create_element(1);
    let first = host.ui.create_element(1);
    for size in [0, 1] { host.ui.set_style_value(first, size, 1, 16.); }
    host.ui.insert(root, first, 0);
    host.begin_scene(root as f64).unwrap();
    let frame = |host: &mut LapisCompositor| {
        host.ui.layout(root, 16., 16.);
        host.generate_scene().unwrap();
        host.tx.scrollable(crate::ui::scene::group_id(first as u32), ScrollRec { contentW: 16., contentH: 200., ..Default::default() }).unwrap();
        host.tx.animate(crate::ui::scene::group_id(first as u32), AnimateRec { prop: Prop::ScrollY, target: 80., ..Default::default() }).unwrap();
        host.commit().unwrap();
        host.step(16.).unwrap();
    };
    frame(&mut host);
    assert_eq!(host.scroll_pos(first as f64, 1.), 80.);
    host.ui.remove(first);
    for generation in 2..=257 {
        let next = host.ui.create_element(1);
        assert_eq!((next as u32 & 0xffffff, next >> 24), (first as u32 & 0xffffff, generation));
        host.ui.insert(root, next, 0);
        host.ui.layout(root, 16., 16.);
        assert_eq!(host.scroll_pos(next as f64, 1.), 0., "generation {generation}");
        assert_eq!(host.scene.scroll.current(next, 1, host.transport()), 0.);
        let geometry = super::a11y::Presented { transport: host.transport(), edit: &host.edit };
        assert_eq!(crate::ui::semantics::Geometry::scroll(&geometry, next), [0.; 2]);
        if generation < 257 { host.ui.remove(next); }
    }
    host.shut_down();
}

/// One slot through more values than the short id tells apart, each given back by T0 before the next: a handle reads its own value,
/// and neither an old handle nor one without its high word is any value's.
#[test]
fn a_value_slot_is_reused_past_its_short_generations() {
    let _serial = crate::SESSION_TEST_LOCK.lock();
    let mut host = host(1 << 16);
    let frame = |host: &mut LapisCompositor| { host.commit().unwrap(); host.step(16.).unwrap(); };
    let mut old = 0.;
    for generation in 1..=257 {
        let v = host.value_create(f64::from(generation), f64::from(ValueFlag::Subscribed)).unwrap();
        let raw = v as u64;
        assert_eq!((raw & 0xffffff, raw >> 24), (6, u64::from(generation as u32)));
        frame(&mut host);
        assert_eq!(host.value_get(v, 0.), f64::from(generation));
        assert_eq!(host.value_get(v, 2.) as u32 & ValuePresent::Live, ValuePresent::Live, "from the compositor's row");
        let events: Vec<_> = std::iter::from_fn(|| host.session.as_mut().unwrap().transport().unwrap().poll())
            .filter(|e| e.kind == CompositorEventKind::ValueChange).map(|e| (u64::from(e.id) | u64::from(e.high) << 32, e.a)).collect();
        assert_eq!(events, [(raw, f64::from(generation))]);
        for wrong in [old, v + 4294967296., f64::from(raw as u32)] {
            assert!(wrong == v || host.value_get(wrong, 0.).is_nan(), "generation {generation}: {wrong}");
        }
        host.value_release(v).unwrap();
        assert!(host.value_get(v, 0.).is_nan());
        frame(&mut host);
        old = v;
    }
    host.shut_down();
}

/// A node past the session's table is an error of the frame, which leaves what is on screen; it is not a picture with holes in it.
#[test]
fn a_node_past_the_table_is_an_error() {
    let _serial = crate::SESSION_TEST_LOCK.lock();
    let mut host = host(1 << 16);
    let root = host.ui.create_element(1);
    host.begin_scene(root as f64).unwrap();
    let shown = |host: &LapisCompositor, h: i64| host.transport().unwrap().presented_node(h).is_some();
    let frame = |host: &mut LapisCompositor| {
        host.ui.layout(root, 16., 16.);
        host.generate_scene()?;
        host.commit()?;
        host.step(16.)
    };
    let mut nodes = vec![];
    while nodes.len() < 62 {
        nodes.push(host.ui.create_element(1));
        host.ui.insert(root, *nodes.last().unwrap(), 0);
    }
    frame(&mut host).unwrap();
    assert!(shown(&host, nodes[61]), "slot 63, the last");
    let a = nodes.pop().unwrap();
    host.ui.remove(a);
    let [last, past] = [0; 2].map(|_| host.ui.create_element(1));
    assert_eq!([last, past].map(|h| h & 0xffffff), [63, 64]);
    host.ui.insert(root, last, 0);
    host.ui.insert(root, past, 0);
    for _ in 0..2 {
        assert!(frame(&mut host).unwrap_err().contains("TooManyNodes"));
        assert!(host.tx.is_empty());
    }
    host.ui.remove(past);
    frame(&mut host).unwrap();
    assert!(shown(&host, last) && shown(&host, nodes[0]));
    host.shut_down();
}

#[test]
fn pending_scene_blocks_begin_scene_and_releases_unmounted_first_time_upload() {
    let _serial = crate::SESSION_TEST_LOCK.lock();
    let mut host = host(1024);
    let root = host.ui.create_element(1);
    let img_el = host.ui.create_element(crate::ui::tree::K_IMAGE as i32);
    host.ui.insert(root, img_el, 0);
    for p in [0, 1] {
        host.ui.set_style_value(root, p, 1, 16.);
        host.ui.set_style_value(img_el, p, 1, 8.);
    }
    host.begin_scene(root as f64).unwrap();
    let mv = host.value_create(0., 0.).unwrap();
    for i in 0..100 { host.value_set(mv, f64::from(i), false); }
    host.ui.layout(root, 16., 16.);
    host.generate_scene().unwrap();
    assert_eq!(host.commit(), Ok(1.));

    let img_id = host.ui.images.add(crate::image::Decoded { width: 1, height: 1, pixels: vec![0xff0000ff] }).unwrap();
    host.ui.set_image(img_el, img_id, 1);
    host.ui.layout(root, 16., 16.);
    host.generate_scene().unwrap();
    assert_eq!(host.commit(), Ok(-1.), "ring full: scene stays pending");
    assert!(host.begin_scene(root as f64).unwrap_err().contains("awaiting publication"));

    host.ui.remove(img_el);
    host.ui.images.release(img_id);
    host.step(16.).unwrap();
    let asked = wakes(&host);
    assert_eq!(host.commit(), Ok(2.), "pending upload now commits");
    assert_eq!(host.ui.images.releases(), &[img_id], "commit_upload queues ReleaseImage for T0");
    assert!(asked.load(Ordering::SeqCst) >= 1, "host is woken to flush ReleaseImage");

    host.ui.layout(root, 16., 16.);
    host.generate_scene().unwrap();
    assert_eq!(host.commit(), Ok(3.));
    host.step(16.).unwrap();
    assert!(host.ui.images.releases().is_empty());
    host.shut_down();
}
