import { blake2b } from "@noble/hashes/blake2.js";

export async function blake2b224(input: string | Uint8Array): Promise<Uint8Array> {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  const digest = blake2b(bytes, { dkLen: 28 });
  return Uint8Array.from(digest);
}
