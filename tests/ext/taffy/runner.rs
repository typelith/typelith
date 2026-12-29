// Copied into crates/lapis/tests/ by run.sh for the duration of one run. Reads the cases that
// tools/ext-source/convert/taffy.mjs wrote (LITH_EXT_INPUT) and compares every node's box.
use lapis::ui::tree::Ui;

struct Case {
    id: String,
    viewport: [f64; 2],
    checks: usize,
    nodes: Vec<(usize, Vec<(u32, u32, f64)>)>,
    expected: Vec<[f64; 4]>,
}

fn read(text: &str) -> Vec<Case> {
    let mut cases: Vec<Case> = Vec::new();
    for line in text.lines() {
        let f: Vec<&str> = line.split(' ').collect();
        let num = |i: usize| f[i].parse::<f64>().expect("number");
        match f[0] {
            "C" => cases.push(Case { id: f[1].into(), viewport: [num(2), num(3)], checks: num(4) as usize, nodes: Vec::new(), expected: Vec::new() }),
            "N" => {
                let style = f.get(2).copied().unwrap_or("").split(',').filter(|s| !s.is_empty()).map(|s| {
                    let p: Vec<&str> = s.split(':').collect();
                    (p[0].parse().expect("prop"), p[1].parse().expect("mode"), p[2].parse().expect("value"))
                }).collect();
                cases.last_mut().expect("case").nodes.push((num(1) as usize, style));
            }
            "E" => cases.last_mut().expect("case").expected.push([num(1), num(2), num(3), num(4)]),
            other => panic!("unknown line {other}"),
        }
    }
    cases
}

/// Returns the differences and the number of nodes compared.
fn run(c: &Case) -> (Vec<String>, usize) {
    let mut ui = Ui::default();
    // The wrapper stands for the viewport: a row that does not stretch, so an auto sized root is as wide as its content.
    let wrap = ui.create_element(1);
    ui.set_style_value(wrap, 27, 1, 1.0);
    ui.set_style_value(wrap, 29, 1, 1.0);
    let mut stack: Vec<i64> = vec![wrap];
    let mut nodes = Vec::new();
    for (depth, style) in &c.nodes {
        stack.truncate(depth + 1);
        let h = ui.create_element(1);
        ui.insert(stack[*depth], h, 0);
        for &(prop, mode, value) in style {
            ui.set_style_value(h, prop, mode, value);
        }
        stack.push(h);
        nodes.push((*depth, h));
    }
    let size = |v: f64| if v == 0.0 { 100_000.0 } else { v };
    ui.layout(wrap, size(c.viewport[0]), size(c.viewport[1]));
    // Upstream rounds the edges in window coordinates (`use-rounding`), so do the same from the parent-relative boxes.
    let mut origins: Vec<[f64; 2]> = vec![[0.0, 0.0]];
    let mut wrong = Vec::new();
    let mut compared = 0;
    for (i, ((depth, h), want)) in nodes.iter().zip(&c.expected).enumerate() {
        let b = ui.node_box(*h);
        origins.truncate(depth + 1);
        let parent = origins[*depth];
        let at = [parent[0] + b[0], parent[1] + b[1]];
        origins.push(at);
        let got = [
            at[0].round() - parent[0].round(),
            at[1].round() - parent[1].round(),
            (at[0] + b[2]).round() - at[0].round(),
            (at[1] + b[3]).round() - at[1].round(),
        ];
        compared += 1;
        if got != *want {
            wrong.push(format!("node {i} want {want:?} got {got:?}"));
        }
    }
    (wrong, compared)
}

#[test]
#[ignore]
fn ext_taffy() {
    let path = std::env::var("LITH_EXT_INPUT").expect("LITH_EXT_INPUT");
    let cases = read(&std::fs::read_to_string(path).expect("input"));
    assert!(!cases.is_empty(), "no cases");
    let sabotage = std::env::var("LITH_EXT_SABOTAGE").is_ok();
    let mut count = std::collections::BTreeMap::new();
    for c in &cases {
        let result = std::panic::catch_unwind(|| run(c));
        let (category, detail) = match result {
            Err(e) => ("crash", e.downcast_ref::<String>().cloned().unwrap_or_default()),
            Ok((_, n)) if n != c.checks || c.checks == 0 => ("unchecked", format!("compared {n}, source has {}", c.checks)),
            Ok((wrong, _)) if wrong.is_empty() => (if sabotage { "green" } else { "pass" }, String::new()),
            Ok((wrong, _)) => (if sabotage { "red" } else { "mismatch" }, wrong.join("; ")),
        };
        *count.entry(category).or_insert(0) += 1;
        if category != "pass" && category != "red" {
            println!("{category} {} {detail}", c.id);
        }
    }
    let zero = cases.iter().filter(|c| c.expected.iter().all(|b| b[2] == 0.0 && b[3] == 0.0)).count();
    println!("summary cases={} all_zero={zero} {count:?}", cases.len());
}
