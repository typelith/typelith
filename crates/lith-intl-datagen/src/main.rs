//! lith-intl-datagen --locales en,zh-Hans [--groups plural,number] --out <file>
//! Writes the lith-intl data package (format in lib.rs). Called by the compiler driver (packages/compiler/src/driver/project/intl-data.ts).
fn main() {
    let mut locales: Option<Vec<String>> = None;
    let mut groups: Vec<String> = Vec::new();
    let mut out: Option<String> = None;
    let mut args = std::env::args().skip(1);
    let split = |s: String| s.split(',').filter(|x| !x.is_empty()).map(str::to_string).collect::<Vec<_>>();
    while let Some(a) = args.next() {
        match a.as_str() {
            "--locales" => locales = args.next().map(split),
            "--groups" => groups = args.next().map(split).unwrap_or_default(),
            "--out" => out = args.next(),
            "--list-groups" => {
                println!("{}", lith_intl_datagen::GROUPS.join(","));
                return;
            }
            _ => usage(),
        }
    }
    let (Some(locales), Some(out)) = (locales, out) else { usage() };
    if locales.is_empty() {
        eprintln!("lith-intl-datagen: --locales is empty");
        std::process::exit(2);
    }
    match lith_intl_datagen::export(&locales, &groups) {
        Ok(bytes) => {
            let tmp = format!("{out}.tmp{}", std::process::id());
            if let Err(e) = std::fs::write(&tmp, &bytes).and_then(|_| std::fs::rename(&tmp, &out)) {
                eprintln!("lith-intl-datagen: {out}: {e}");
                std::process::exit(1);
            }
        }
        Err(e) => {
            eprintln!("lith-intl-datagen: {e}");
            std::process::exit(1);
        }
    }
}

fn usage() -> ! {
    eprintln!("usage: lith-intl-datagen --locales <tag,…> [--groups <group,…>] --out <file>");
    std::process::exit(2);
}
