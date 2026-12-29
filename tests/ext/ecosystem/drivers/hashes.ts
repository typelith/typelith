import { sha3_256 } from '../../.vendor/ecosystem/hashes/sha3.js';
import { blake2b } from '../../.vendor/ecosystem/hashes/blake2.js';
import { blake3 } from '../../.vendor/ecosystem/hashes/blake3.js';
import { ripemd160 } from '../../.vendor/ecosystem/hashes/legacy.js';
import { hkdf } from '../../.vendor/ecosystem/hashes/hkdf.js';
import { sha256 } from '../../.vendor/ecosystem/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '../../.vendor/ecosystem/hashes/utils.js';

for (const input of ['', 'abc', 'abc'.repeat(512)]) {
  console.log(bytesToHex(sha3_256(input)), bytesToHex(blake2b(input)));
  console.log(bytesToHex(blake3(input)), bytesToHex(ripemd160(input)));
}
// RFC 5869 A.1
console.log(bytesToHex(hkdf(sha256, new Uint8Array(22).fill(11),
  hexToBytes('000102030405060708090a0b0c'), hexToBytes('f0f1f2f3f4f5f6f7f8f9'), 42)));
