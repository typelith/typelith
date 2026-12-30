// The members of an exported JWK come in Node's order.
const s = crypto.subtle;
const show = async (name: string, key: CryptoKey): Promise<void> => console.log(name, Object.keys(await s.exportKey("jwk", key)).join());
const aes = await s.importKey("raw", new Uint8Array(16), "AES-GCM", true, ["encrypt"]);
console.log(JSON.stringify(await s.exportKey("jwk", aes)));
await show("HMAC", await s.importKey("raw", new Uint8Array(32), { name: "HMAC", hash: "SHA-256" }, true, ["sign", "verify"]));
const ec = await s.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]) as CryptoKeyPair;
await show("EC public", ec.publicKey);
await show("EC private", ec.privateKey);
const ed = await s.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]) as CryptoKeyPair;
await show("OKP public", ed.publicKey);
await show("OKP private", ed.privateKey);
const n = "wVcs5iVCaYEpS6iTm9_vDTuqaFzjcoICZXB4TVF-29Zolv8yw-37Gs-r29z7urzSWtQyGUofktO43XgGkN1GiCdWwk2NTr-VDEq1j7ewhBlFn7ez-OMimJ0H_EIGpfnWjov7znrWQR4D2U8vYhV0FfYemnet1ykVYRSLiLmmp8SONVd1ZG9ubt7ZIz-UQkhuwkknL5-zmgueBctR2xOhRTG0W03ghNMImoix-BSae9GBY_OHHaci1HJzsyGX2uGKH7SayRpKwN1CZG5mBO76A09F4hY2Gli7h026Kuaf4tK1gZlHKDcKrC6Zvz7J0XerFYWnNdrQTMmXUg_62PaJhw";
const rsa = await s.importKey("jwk", { kty: "RSA", n, e: "AQAB" }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, true, ["verify"]);
await show("RSA public", rsa);
