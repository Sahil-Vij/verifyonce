import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, test } from "node:test";
import { newRecipient, open, seal, type Sealed } from "../src/platform/seal.ts";

const aad = "consent-1|session-1|0";
const message = new TextEncoder().encode(JSON.stringify({ gross_annual_income: "24000000" }));

function flip(b64: string, at = 0): string {
  const bytes = Buffer.from(b64, "base64url");
  bytes[at] ^= 1;
  return bytes.toString("base64url");
}

describe("seal and open", () => {
  test("the recipient gets the plaintext back", () => {
    const recipient = newRecipient();
    const sealed = seal(message, recipient.publicKey, recipient.nonce, aad);
    assert.deepEqual(open(sealed, recipient.privateKey, recipient.nonce, aad), message);
  });

  test("two seals of the same data look different", () => {
    const recipient = newRecipient();
    const a = seal(message, recipient.publicKey, recipient.nonce, aad);
    const b = seal(message, recipient.publicKey, recipient.nonce, aad);
    assert.notEqual(a.ciphertext, b.ciphertext);
    assert.notEqual(a.senderPublicKey, b.senderPublicKey);
  });

  test("a different private key can't open it", () => {
    const recipient = newRecipient();
    const sealed = seal(message, recipient.publicKey, recipient.nonce, aad);
    assert.throws(() => open(sealed, newRecipient().privateKey, recipient.nonce, aad));
  });

  test("a changed aad fails", () => {
    const recipient = newRecipient();
    const sealed = seal(message, recipient.publicKey, recipient.nonce, aad);
    assert.throws(() => open(sealed, recipient.privateKey, recipient.nonce, "consent-1|session-1|1"));
  });

  test("the wrong recipient nonce fails", () => {
    const recipient = newRecipient();
    const sealed = seal(message, recipient.publicKey, recipient.nonce, aad);
    assert.throws(() => open(sealed, recipient.privateKey, randomBytes(32), aad));
  });

  for (const field of ["ciphertext", "iv", "tag", "senderPublicKey", "senderNonce"] as const) {
    test(`a flipped bit in ${field} fails`, () => {
      const recipient = newRecipient();
      const sealed: Sealed = seal(message, recipient.publicKey, recipient.nonce, aad);
      assert.throws(() => open({ ...sealed, [field]: flip(sealed[field]) }, recipient.privateKey, recipient.nonce, aad));
    });
  }

  test("keys and nonces of the wrong length are refused", () => {
    const recipient = newRecipient();
    assert.throws(() => seal(message, recipient.publicKey.subarray(0, 31), recipient.nonce, aad), /public key/);
    assert.throws(() => seal(message, recipient.publicKey, recipient.nonce.subarray(0, 16), aad), /nonce/);
  });
});
