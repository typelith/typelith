//! Style tables for the unit tests, laid out as `StyleRegistry.table()` of the compiler writes them.
use super::{StyleCond, StyleProps, tokens::COLOR_COUNT};

/// The first number of the palette in a table with `containers` container sizes.
pub(crate) fn palette_at(containers: usize) -> usize {
    8 + containers
}

/// StyleId 0 is the empty style, StyleId k + 1 has the records `styles[k]`; every theme color is 0 and no record names one.
pub(crate) fn style_table(containers: &[f64], styles: &[Vec<(StyleCond, StyleProps)>]) -> Vec<f64> {
    let mut data = vec![(styles.len() + 1) as f64, 640., 768., 1024., 1280., 1536., containers.len() as f64];
    data.extend(containers);
    data.push(COLOR_COUNT as f64);
    data.extend([0.; 2 * COLOR_COUNT]);
    data.push(0.);
    data.extend(styles.iter().map(|records| records.len() as f64));
    for (c, props) in styles.iter().flatten() {
        let head: [f64; 10] = [0., c.req.into(), c.forbid.into(), c.rank, c.req2.into(), c.forbid2.into(),
            c.req_container.into(), c.forbid_container.into(), c.phase.into(), c.state_eq.into()];
        data.extend(head);
        data.extend(props.fields());
    }
    data
}

/// One unconditional record per style: StyleId k + 1 is `rows[k]`.
pub(crate) fn class_table(rows: &[StyleProps]) -> Vec<f64> {
    style_table(&[], &rows.iter().map(|props| vec![(StyleCond::default(), props.clone())]).collect::<Vec<_>>())
}
