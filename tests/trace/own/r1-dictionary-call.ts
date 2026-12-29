const callbacks: Record<string, () => void> = {};
function overwrite(r: Record<string, unknown>): void { r.bad = 4; }
overwrite(callbacks);
console.log(callbacks.missing);
try { const cb = callbacks.bad; if (cb !== undefined) cb(); } catch (e) { console.log(e instanceof TypeError); }
