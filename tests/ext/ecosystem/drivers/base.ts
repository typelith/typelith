import { base16, base32, base58, base64, bech32 } from '../../.vendor/ecosystem/base/index.js';

for (const bytes of [new Uint8Array([0, 0, 255, 128]), new TextEncoder().encode('foobar')]) {
  for (const codec of [base16, base32, base58, base64]) {
    const text = codec.encode(bytes);
    console.log(text, codec.decode(text).join(','));
  }
  const address = bech32.encode('test', bech32.toWords(bytes));
  console.log(address, bech32.decodeToBytes(address).bytes.join(','));
}
