import { encodePacket, decodePacket } from "./codec.js";
import type { FragmentOptions, LevisPacket } from "./types.js";

const DEFAULT_MTU = 1200;
const DEFAULT_HEADER = 39;

export function fragmentPacket(packet: LevisPacket, opts: FragmentOptions = {}): Uint8Array[] {
  const mtu = opts.mtu ?? DEFAULT_MTU;
  const headerBytes = opts.headerBytes ?? DEFAULT_HEADER;
  const payload = packet.optionalData ?? new Uint8Array(0);
  const chunk = Math.max(1, mtu - headerBytes);
  const total = Math.max(1, Math.ceil(payload.length / chunk));

  const out: Uint8Array[] = [];
  for (let i = 0; i < total; i++) {
    const start = i * chunk;
    const end = Math.min(payload.length, start + chunk);
    const frag: LevisPacket = {
      ...packet,
      seqNum: i,
      seqLen: total,
      optionalData: payload.slice(start, end),
      checksum: 0,
    };
    out.push(encodePacket(frag));
  }
  return out;
}

export function reassembleFragments(frags: Uint8Array[]): LevisPacket {
  if (frags.length === 0) throw new Error("no fragments");

  const decoded = frags.map(decodePacket).sort((a, b) => a.seqNum - b.seqNum);
  const expected = decoded[0].seqLen;
  if (decoded.length !== expected) throw new Error("missing fragments");

  for (let i = 0; i < decoded.length; i++) {
    if (decoded[i].seqNum !== i) throw new Error(`fragment gap at ${i}`);
  }

  const totalLen = decoded.reduce((n, d) => n + (d.optionalData?.length ?? 0), 0);
  const payload = new Uint8Array(totalLen);
  let off = 0;
  for (const d of decoded) {
    const part = d.optionalData ?? new Uint8Array(0);
    payload.set(part, off);
    off += part.length;
  }

  const base = decoded[0];
  return {
    ...base,
    seqNum: 0,
    seqLen: expected,
    optionalData: payload,
  };
}
