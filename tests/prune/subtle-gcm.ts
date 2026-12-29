const key = await crypto.subtle.importKey("raw", new Uint8Array(32), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
const iv = new Uint8Array(12);
const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new Uint8Array(3));
console.log(new Uint8Array(sealed).toHex(), new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, sealed)).toHex());
