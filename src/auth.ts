import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { decodePacket, encodePacket } from "./codec.js";
import type { LevisPacket } from "./types.js";

// ---------------------------------------------------------------------------
export interface AuthChannelConfig {
  secret: Uint8Array | string;
  channelId?: string;
  replayWindowSize?: number;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function canonicalJson(obj: Record<string, string>): string {
  return JSON.stringify(obj, Object.keys(obj).sort());
}

export class AuthenticatedChannel {
  private secret: Uint8Array;
  readonly channelId: string;
  private replayWindowSize: number;
  private seenNonces: string[] = [];

  constructor(config: AuthChannelConfig) {
    this.secret =
      typeof config.secret === "string"
        ? textEncoder.encode(config.secret)
        : config.secret;
    if (this.secret.length === 0) {
      throw new Error("Authenticated channel secret must not be empty");
    }
    this.channelId = config.channelId ?? "p2p-icn";
    if (!this.channelId) {
      throw new Error("Authenticated channel_id must not be empty");
    }
    this.replayWindowSize = config.replayWindowSize ?? 32;
    if (this.replayWindowSize < 1) {
      throw new Error("replay_window_size must be at least 1");
    }
  }

  private mac(nonce: string, packetHex: string): string {
    const payload = canonicalJson({
      channel_id: this.channelId,
      nonce,
      packet_hex: packetHex,
    });
    return createHmac("sha256", this.secret)
      .update(textEncoder.encode(payload))
      .digest("hex");
  }

  encode(packet: LevisPacket, nonce?: string): Uint8Array {
    const envelopeNonce = nonce ?? randomUUID().replace(/-/g, "");
    const packetHex = Buffer.from(encodePacket(packet)).toString("hex");
    const envelope = canonicalJson({
      channel_id: this.channelId,
      nonce: envelopeNonce,
      packet_hex: packetHex,
      mac: this.mac(envelopeNonce, packetHex),
    });
    return textEncoder.encode(envelope);
  }

  decode(wire: Uint8Array): LevisPacket {
    const raw = JSON.parse(textDecoder.decode(wire));
    if (typeof raw !== "object" || raw === null) {
      throw new Error("Authenticated envelope must be a JSON object");
    }

    const { channel_id, nonce, packet_hex, mac } = raw;
    if (channel_id !== this.channelId) {
      throw new Error("Authenticated envelope channel_id mismatch");
    }
    if (typeof nonce !== "string" || !nonce) {
      throw new Error("Authenticated envelope nonce must be a non-empty string");
    }
    if (typeof packet_hex !== "string" || !packet_hex) {
      throw new Error("Authenticated envelope packet_hex must be a non-empty string");
    }
    if (typeof mac !== "string" || !mac) {
      throw new Error("Authenticated envelope mac must be a non-empty string");
    }

    const expectedMac = this.mac(nonce, packet_hex);
    const macBuf = Buffer.from(mac, "hex");
    const expectedBuf = Buffer.from(expectedMac, "hex");
    if (macBuf.length !== expectedBuf.length || !timingSafeEqual(macBuf, expectedBuf)) {
      throw new Error("Authenticated envelope MAC verification failed");
    }

    if (this.seenNonces.includes(nonce)) {
      throw new Error("Authenticated envelope nonce replay detected");
    }

    this.seenNonces.push(nonce);
    while (this.seenNonces.length > this.replayWindowSize) {
      this.seenNonces.shift();
    }

    return decodePacket(Buffer.from(packet_hex, "hex"));
  }
}
