const text = new TextDecoder("windows-1252").decode(new Uint8Array([128]));
console.log(text, /^€$/.test(text));
