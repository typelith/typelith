// The direct call from WPT webcrypto/random is outside the integer-view constraint.
try { console.log(crypto.getRandomValues(new Float32Array(6)).length); }
catch (e) { console.log((e as DOMException).name); }
