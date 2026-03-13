import { internetChecksum16 } from "./checksum.js";
import type { LevisPacket } from "./types.js";

const FIXED_HEADER_LEN = 28 + 1 + 4 + 4 + 2;

export function encodePacket(packet: LevisPacket): Uint8Array {
  if (packet.ndnPayloadHash.length !== 28) {
    throw new Error("ndnPayloadHash must be 28 bytes (224 bits)");
  }

  const dataLen = packet.optionalData?.length ?? 0;
  const out = new Uint8Array(FIXED_HEADER_LEN + dataLen);
  let off = 0;

  out.set(packet.ndnPayloadHash, off);
  off += 28;

  out[off++] = packet.msgType & 0x07;

  const view = new DataView(out.buffer);
  view.setUint32(off, packet.seqNum >>> 0, false);
  off += 4;
  view.setUint32(off, packet.seqLen >>> 0, false);
  off += 4;

  view.setUint16(off, 0, false);
  off += 2;

  if (packet.optionalData) out.set(packet.optionalData, off);

  const csum = internetChecksum16(out);
  view.setUint16(28 + 1 + 4 + 4, csum, false);

  return out;
}

export function decodePacket(bytes: Uint8Array): LevisPacket {
  if (bytes.length < FIXED_HEADER_LEN) {
    throw new Error("packet too short");
  }

  const ndnPayloadHash = bytes.slice(0, 28);
  const msgType = bytes[28] & 0x07;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const seqNum = view.getUint32(29, false);
  const seqLen = view.getUint32(33, false);
  const checksum = view.getUint16(37, false);
  const optionalData = bytes.length > FIXED_HEADER_LEN ? bytes.slice(FIXED_HEADER_LEN) : undefined;

  const verify = bytes.slice();
  const vv = new DataView(verify.buffer, verify.byteOffset, verify.byteLength);
  vv.setUint16(37, 0, false);
  const computed = internetChecksum16(verify);
  if (computed !== checksum) {
    throw new Error(`checksum mismatch: expected ${checksum}, got ${computed}`);
  }

  return {
    ndnPayloadHash,
    msgType,
    seqNum,
    seqLen,
    checksum,
    optionalData,
  };
}
