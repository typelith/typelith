// What only a development program may hold: the hot reload receiver with its authenticated transport, the executable
// memory that patches go into, and the entry points that compiled development code calls.
const HOT = /::(?:hot|hot_hook|hot_receiver|jit_exec|dev_transport|dev_cbor)::|lith_hot|lith_fslot|lithrt_set_idle_hook|lith_cg_(?:call_member|set_property)|lith_members\.|\$g[0-9]+$/;

/**
 * The symbols of `nm -C` that only the hot path has. The compiler keeps one body for functions of the same code, under all their
 * names: one that also has a name outside the hot path is not code of the hot path.
 */
export function hotSymbols(nm) {
  const lines = nm.split('\n').filter(Boolean), at = line => line.split(' ')[0];
  const shared = new Set(lines.filter(line => /^[0-9a-f]+ [tTwW] /.test(line) && !HOT.test(line)).map(at));
  return lines.filter(line => HOT.test(line) && !shared.has(at(line)));
}
