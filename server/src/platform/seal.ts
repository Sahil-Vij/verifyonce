import {
  createCipheriv,
  createDecipheriv,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  type KeyObject,
} from "node:crypto";

/**
 * Encrypts what a source releases so only the organisation that asked can read it, as Account
 * Aggregator fetches do: the org sends a fresh X25519 public key and a nonce, the source answers with
 * its own throwaway key and nonce, and both sides derive the same AES key from the shared secret.
 * Nothing in between, the consent manager included, can open it.
 */
export type Sealed = {
  ciphertext: string;
  iv: string;
  tag: string;
  senderPublicKey: string;
  senderNonce: string;
};

const INFO = "verifyonce-fetch-v1";
const KEY_BYTES = 32;
const NONCE_BYTES = 32;
const IV_BYTES = 12;

export type Recipient = { publicKey: Uint8Array; privateKey: KeyObject; nonce: Uint8Array };

/** A one-off key pair and nonce for one fetch session. Never reuse it for another session. */
export function newRecipient(): Recipient {
  const { publicKey, privateKey } = generateKeyPairSync("x25519");
  return { publicKey: rawPublicKey(publicKey), privateKey, nonce: randomBytes(NONCE_BYTES) };
}

export function seal(plaintext: Uint8Array, recipientPublicKey: Uint8Array, recipientNonce: Uint8Array, aad: string): Sealed {
  checkLength(recipientPublicKey, KEY_BYTES, "public key");
  checkLength(recipientNonce, NONCE_BYTES, "nonce");
  const sender = generateKeyPairSync("x25519");
  const senderNonce = randomBytes(NONCE_BYTES);
  const key = deriveKey(sender.privateKey, importPublicKey(recipientPublicKey), recipientNonce, senderNonce);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(aad));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return {
    ciphertext: b64(ciphertext),
    iv: b64(iv),
    tag: b64(cipher.getAuthTag()),
    senderPublicKey: b64(rawPublicKey(sender.publicKey)),
    senderNonce: b64(senderNonce),
  };
}

/** Throws if the key or nonce is wrong, the aad differs, or any part was changed on the way. */
export function open(sealed: Sealed, recipientPrivateKey: KeyObject, recipientNonce: Uint8Array, aad: string): Uint8Array {
  const senderPublicKey = unb64(sealed.senderPublicKey);
  const senderNonce = unb64(sealed.senderNonce);
  const iv = unb64(sealed.iv);
  const tag = unb64(sealed.tag);
  checkLength(senderPublicKey, KEY_BYTES, "public key");
  checkLength(senderNonce, NONCE_BYTES, "nonce");
  checkLength(iv, IV_BYTES, "iv");
  // GCM accepts shorter tags unless told otherwise, which would make forging easier.
  checkLength(tag, 16, "tag");
  const key = deriveKey(recipientPrivateKey, importPublicKey(senderPublicKey), recipientNonce, senderNonce);
  const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(tag);
  return new Uint8Array(Buffer.concat([decipher.update(unb64(sealed.ciphertext)), decipher.final()]));
}

function deriveKey(privateKey: KeyObject, publicKey: KeyObject, recipientNonce: Uint8Array, senderNonce: Uint8Array): Buffer {
  const shared = diffieHellman({ privateKey, publicKey });
  // Both nonces go into the salt, so a key is never derived twice even if one side repeats a nonce.
  const salt = Buffer.concat([recipientNonce, senderNonce]);
  return Buffer.from(hkdfSync("sha256", shared, salt, INFO, 32));
}

function importPublicKey(raw: Uint8Array): KeyObject {
  return createPublicKey({ key: { kty: "OKP", crv: "X25519", x: b64(raw) }, format: "jwk" });
}

function rawPublicKey(key: KeyObject): Uint8Array {
  return unb64(key.export({ format: "jwk" }).x as string);
}

function checkLength(bytes: Uint8Array, length: number, what: string): void {
  if (bytes.length !== length) throw new Error(`${what} must be ${length} bytes, got ${bytes.length}`);
}

function b64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

function unb64(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, "base64url"));
}
