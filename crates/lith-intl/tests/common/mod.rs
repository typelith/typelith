// Data package for tests: exported by lith-intl-datagen from ICU4X's full baked data (offline)
use lith_intl::Intl;

pub fn intl(locales: &[&str], groups: &[&str]) -> Intl {
    let l: Vec<String> = locales.iter().map(|s| s.to_string()).collect();
    let g: Vec<String> = groups.iter().map(|s| s.to_string()).collect();
    let bytes = lith_intl_datagen::export(&l, &g).expect("export");
    Intl::from_static(Box::leak(bytes.into_boxed_slice())).expect("parse")
}
