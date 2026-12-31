import { FIELDS } from "../../dist/lapis-compiler/src/style.js";

/** The records of style `id` in `reg.table()`, read as `UiStyle::register` does. */
export function tableRecords(reg, id) {
  const table = reg.table();
  let at = 0;
  const take = n => { at += n; return table.slice(at - n, at); };
  const [styles] = take(6);
  take(take(1)[0]);
  take(2 * take(1)[0]);
  return take(styles).map(count => Array.from({ length: count }, () => {
    const refs = take(take(1)[0]);
    const [req, forbid, rank, req2, forbid2, reqContainer, forbidContainer, phase, stateEq] = take(9);
    const values = take(FIELDS.length);
    return { refs, req, forbid, rank, req2, forbid2, reqContainer, forbidContainer, phase, stateEq, props: Object.fromEntries(FIELDS.map((name, i) => [name, values[i]])) };
  }))[id];
}
