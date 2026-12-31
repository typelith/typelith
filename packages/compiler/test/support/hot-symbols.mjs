// What only a development program may hold: the hot reload receiver with its authenticated transport, the executable
// memory that patches go into, the debugger, and the entry points that compiled development code calls.
const HOT = /::(?:hot|hot_hook|jit_exec|inspector|inspect|inspect_heap)::|lith_dev_transport|lith_inspector|lith_inspect_|lith_debug_|lith_hot|lith_fslot|lithrt_set_idle_hook|lith_cg_(?:call_member|set_property)|lith_members\.|\$g[0-9]+$/;

/**
 * The symbols of `nm -C` that only a development program has. The compiler keeps one body for functions of the same code, under all their
 * names: one that also has a name outside that is not development code.
 */
export const hotSymbols = nm => onlyNamed(nm, HOT);

/** The lines of `nm -C` that match `pattern` at an address that no function of another name shares. */
export function onlyNamed(nm, pattern) {
  const lines = nm.split('\n').filter(Boolean), at = line => line.split(' ')[0];
  const shared = new Set(lines.filter(line => /^[0-9a-f]+ [tTwW] /.test(line) && !pattern.test(line)).map(at));
  return lines.filter(line => pattern.test(line) && !shared.has(at(line)));
}
