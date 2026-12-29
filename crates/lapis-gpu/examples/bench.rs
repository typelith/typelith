// Frame time: scene B (1200×1200, 200 cards with shadows) drawn several frames on Vulkan (lavapipe here) and on the CPU reference with the same formulas; takes the median.
//
//   cargo run --release --example bench -p lapis-gpu [-- frames]

use lapis_gpu::cpu::CpuBackend;
#[path = "../tests/common/demo.rs"]
mod demo;
use lapis_gpu::vulkan::VulkanBackend;
use lapis_gpu::*;
use std::time::Instant;

fn ms(t: Instant) -> f64 {
    t.elapsed().as_secs_f64() * 1000.0
}

fn median(mut v: Vec<f64>) -> f64 {
    v.sort_by(|a, b| a.partial_cmp(b).unwrap());
    v[v.len() / 2]
}

fn main() {
    let frames: usize = std::env::args().nth(1).and_then(|s| s.parse().ok()).unwrap_or(30);
    let opts = BackendOptions { width: 1200, height: 1200, ..BackendOptions::default() };
    let t = Instant::now();
    let mut vk = match VulkanBackend::new(&opts) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("no Vulkan: {e}");
            std::process::exit(2);
        }
    };
    let t_create = ms(t);
    let t = Instant::now();
    demo::upload_textures(&mut vk).unwrap();
    let t_upload = ms(t);
    println!("device: {}  (LP_NUM_THREADS={})", vk.device_name(), std::env::var("LP_NUM_THREADS").unwrap_or_else(|_| "default".into()));
    println!("create (instance + device + pipelines + atlases): {t_create:.1} ms, texture upload: {t_upload:.1} ms");

    for order in [Order::Painter, Order::Reorder] {
        let t = Instant::now();
        let scene = demo::scene_cards_200(order);
        let t_build = ms(t);
        let t = Instant::now();
        vk.render(&scene).unwrap();
        let first = ms(t);
        let mut render = Vec::new();
        let mut gpu = Vec::new();
        for _ in 0..frames {
            let t = Instant::now();
            let s = vk.render(&scene).unwrap();
            render.push(ms(t));
            gpu.push(s.micros as f64 / 1000.0);
        }
        let t = Instant::now();
        let px = vk.read_back().unwrap();
        let rb = ms(t);
        println!(
            "vulkan {order:?}: {} batches, scene build {t_build:.2} ms, first frame {first:.1} ms, frame median {:.2} ms (min {:.2}), read back {rb:.1} ms, fnv {:08x}",
            scene.batch_count(),
            median(render.clone()),
            render.iter().cloned().fold(f64::INFINITY, f64::min),
            fnv1a(&px)
        );
    }

    let scene = demo::scene_cards_200(Order::Reorder);
    let mut cpu = CpuBackend::new(&opts);
    demo::upload_textures(&mut cpu).unwrap();
    let mut times = Vec::new();
    for _ in 0..5 {
        let t = Instant::now();
        cpu.render(&scene).unwrap();
        times.push(ms(t));
    }
    println!("cpu reference (same formulas, scalar f32, 1 thread): frame median {:.1} ms, fnv {:08x}", median(times), fnv1a(cpu.pixels()));
}
