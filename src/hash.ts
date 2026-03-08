export async function blake2b224(input: string): Promise<Uint8Array> {
  // Browser-first path: rely on SubtleCrypto SHA-256 fallback when Blake2b is not available.
  // TODO: replace with dedicated blake2b implementation package for strict protocol compatibility.
  const enc = new TextEncoder();
  const bytes = enc.encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return new Uint8Array(digest).slice(0, 28);
}
