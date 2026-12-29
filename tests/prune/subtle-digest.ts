console.log(new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(3))).toHex());
