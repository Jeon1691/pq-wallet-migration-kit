import { createPublicKey, verify } from "node:crypto";

/** Raw FIPS 204 public inputs for pure, external ML-DSA-65. */
export type MlDsa65VerificationInput = {
  publicKey: Uint8Array;
  message: Uint8Array;
  signature: Uint8Array;
  context?: Uint8Array;
};

const PUBLIC_KEY_LENGTH = 1952;
const SIGNATURE_LENGTH = 3309;
const MAX_CONTEXT_LENGTH = 255;
const inputFields = new Set(["publicKey", "message", "signature", "context"]);

/**
 * Verify the supplied message bytes against a raw public key and signature.
 * No pre-hashing or algorithm fallback is performed. Defaults to empty context.
 * Bad byte lengths or a mismatched signature return false. Invalid argument
 * types throw TypeError; runtime crypto failures are not swallowed.
 */
export function verifyMlDsa65Signature(input: MlDsa65VerificationInput): boolean {
  if (!input || typeof input !== "object" ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(input)) ||
      Reflect.ownKeys(input).some(key => typeof key !== "string" || !inputFields.has(key))) {
    throw new TypeError("Expected only ML-DSA-65 verification fields");
  }
  const { publicKey, message, signature, context = new Uint8Array() } = input;
  if (!(publicKey instanceof Uint8Array) || !(message instanceof Uint8Array) ||
      !(signature instanceof Uint8Array) || !(context instanceof Uint8Array)) {
    throw new TypeError("ML-DSA-65 inputs must be Uint8Array values");
  }
  if (publicKey.length !== PUBLIC_KEY_LENGTH || signature.length !== SIGNATURE_LENGTH ||
      context.length > MAX_CONTEXT_LENGTH) return false;

  const key = createPublicKey({ key: publicKey, format: "raw-public", asymmetricKeyType: "ml-dsa-65" });
  return verify(null, message, { key, context }, signature);
}
