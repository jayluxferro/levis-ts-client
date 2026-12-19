import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { blake2b } from "@noble/hashes/blake2.js";
import { decodePacket, encodePacket } from "./codec.js";
import type { LevisPacket } from "./types.js";

const LEVIS_MIN_PACKET_SIZE = 39;

export const AEAD_VERSION = 0x01;
export const AEAD_HEADER_SIZE = 17; // 1 (version) + 4 (channelHash) + 4 (salt) + 8 (counter)
export const AEAD_TAG_SIZE = 16;
export const AEAD_OVERHEAD_BYTES = AEAD_HEADER_SIZE + AEAD_TAG_SIZE; // 33 bytes
export const AEAD_REPLAY_WINDOW = 64n;
const U64_MASK = (1n << 64n) - 1n;

export interface BinarySecureChannelOptions {
  secret: string | Uint8Array;
  channelId?: string;
  salt?: Uint8Array;
}

function deriveAeadKey(secret: Uint8Array, channelId: string): Buffer {
  const prefix = Buffer.from(`levis-aead-v1|${channelId}|`, "utf8");
  return createHash("sha256").update(prefix).update(secret).digest();
}

/**
 * Compact 33-byte-overhead ChaCha20-Poly1305 AEAD envelope with RFC 6479
 * 64-bit monotonic sliding-window anti-replay protection.
 */
export class BinarySecureChannel {
  readonly channelId: string;
  private readonly key: Buffer;
  private readonly chHash: Buffer;
  private readonly salt: Buffer;
  private sendCounter = 0n;
  private maxCounter = 0n;
  private windowBitmap = 0n;

  constructor(options: BinarySecureChannelOptions) {
    const rawSecret =
      typeof options.secret === "string"
        ? Buffer.from(options.secret, "utf8")
        : Buffer.from(options.secret);
    if (rawSecret.length === 0) {
      throw new Error("BinarySecureChannel secret must not be empty");
    }
    this.channelId = options.channelId ?? "p2p-icn";
    if (!this.channelId) {
      throw new Error("BinarySecureChannel channelId must not be empty");
    }
    if (options.salt !== undefined) {
      if (options.salt.length !== 4) {
        throw new Error(`AEAD salt must be 4 bytes, got ${options.salt.length}`);
      }
      this.salt = Buffer.from(options.salt);
    } else {
      this.salt = randomBytes(4);
    }
    this.key = deriveAeadKey(rawSecret, this.channelId);
    this.chHash = Buffer.from(
      blake2b(Buffer.from(this.channelId, "utf8"), { dkLen: 28 }).subarray(0, 4)
    );
  }

  encode(
    packet: LevisPacket,
    opts?: { counter?: bigint | number; salt?: Uint8Array }
  ): Uint8Array {
    let ctr: bigint;
    if (opts?.counter !== undefined) {
      ctr = BigInt(opts.counter);
      if (ctr < 1n || ctr > U64_MASK) {
        throw new Error("AEAD counter must be in [1, 2^64 - 1]");
      }
    } else {
      this.sendCounter += 1n;
      ctr = this.sendCounter;
    }

    const frameSalt = opts?.salt ? Buffer.from(opts.salt) : this.salt;
    if (frameSalt.length !== 4) {
      throw new Error(`AEAD salt must be 4 bytes, got ${frameSalt.length}`);
    }

    const header = Buffer.alloc(AEAD_HEADER_SIZE);
    header[0] = AEAD_VERSION;
    this.chHash.copy(header, 1);
    frameSalt.copy(header, 5);
    header.writeBigUInt64BE(ctr, 9);

    const nonce = header.subarray(5, 17);
    const plaintext = Buffer.from(encodePacket(packet));
    const cipher = createCipheriv("chacha20-poly1305", this.key, nonce, {
      authTagLength: AEAD_TAG_SIZE,
    });
    cipher.setAAD(header, { plaintextLength: plaintext.length });
    const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();
    return new Uint8Array(Buffer.concat([header, ct, tag]));
  }

  private checkReplay(counter: bigint): void {
    if (counter < 1n) {
      throw new Error("AEAD counter must be >= 1");
    }
    if (this.maxCounter === 0n) {
      return;
    }
    if (counter <= this.maxCounter) {
      const delta = this.maxCounter - counter;
      if (delta >= AEAD_REPLAY_WINDOW) {
        throw new Error("AEAD counter outside 64-packet replay window");
      }
      if (((this.windowBitmap >> delta) & 1n) !== 0n) {
        throw new Error("AEAD counter replay detected");
      }
    }
  }

  private acceptCounter(counter: bigint): void {
    if (this.maxCounter === 0n) {
      this.maxCounter = counter;
      this.windowBitmap = 1n;
      return;
    }
    if (counter > this.maxCounter) {
      const shift = counter - this.maxCounter;
      if (shift >= AEAD_REPLAY_WINDOW) {
        this.windowBitmap = 1n;
      } else {
        this.windowBitmap = ((this.windowBitmap << shift) & U64_MASK) | 1n;
      }
      this.maxCounter = counter;
      return;
    }
    const delta = this.maxCounter - counter;
    this.windowBitmap |= 1n << delta;
  }

  decode(wire: Uint8Array): LevisPacket {
    const buf = Buffer.from(wire);
    if (buf.length < AEAD_OVERHEAD_BYTES + LEVIS_MIN_PACKET_SIZE) {
      throw new Error(
        `AEAD frame too short: ${buf.length} bytes (minimum ${AEAD_OVERHEAD_BYTES + LEVIS_MIN_PACKET_SIZE})`
      );
    }
    if (buf[0] !== AEAD_VERSION) {
      throw new Error(`Unsupported AEAD frame version: ${buf[0]}`);
    }
    const chHash = buf.subarray(1, 5);
    if (!timingSafeEqual(chHash, this.chHash)) {
      throw new Error("AEAD frame channel_id mismatch");
    }
    const counter = buf.readBigUInt64BE(9);
    this.checkReplay(counter);

    const header = buf.subarray(0, AEAD_HEADER_SIZE);
    const nonce = buf.subarray(5, 17);
    const ct = buf.subarray(AEAD_HEADER_SIZE, buf.length - AEAD_TAG_SIZE);
    const tag = buf.subarray(buf.length - AEAD_TAG_SIZE);

    let plaintext: Buffer;
    try {
      const decipher = createDecipheriv("chacha20-poly1305", this.key, nonce, {
        authTagLength: AEAD_TAG_SIZE,
      });
      decipher.setAAD(header, { plaintextLength: ct.length });
      decipher.setAuthTag(tag);
      plaintext = Buffer.concat([decipher.update(ct), decipher.final()]);
    } catch {
      throw new Error("AEAD authentication failed");
    }

    this.acceptCounter(counter);
    return decodePacket(new Uint8Array(plaintext));
  }
}
