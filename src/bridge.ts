import { WebSocketServer, type RawData, type WebSocket } from "ws";

import { decodePacket, encodePacket } from "./codec.js";
import type { LevisPacket } from "./types.js";
import { MessageType } from "./types.js";

export type LevisBridgePacketResponse = LevisPacket | LevisPacket[] | void;

export interface LevisBridgeOptions {
  port?: number;
  host?: string;
  ackPayload?: string | Uint8Array;
  onPacket?: (packet: LevisPacket) => Promise<LevisBridgePacketResponse> | LevisBridgePacketResponse;
  logger?: Pick<Console, "log" | "error">;
}

export interface LevisBridgeServer {
  readonly port: number;
  close(): Promise<void>;
}

function toUint8Array(data: RawData): Uint8Array {
  if (data instanceof Uint8Array) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (Array.isArray(data)) {
    return Buffer.concat(data);
  }
  return new Uint8Array(data);
}

function normalizePayload(payload: string | Uint8Array | undefined): Uint8Array | undefined {
  if (payload === undefined) return undefined;
  return typeof payload === "string" ? new TextEncoder().encode(payload) : payload;
}

function defaultAck(packet: LevisPacket, ackPayload?: string | Uint8Array): LevisPacket {
  return {
    ndnPayloadHash: packet.ndnPayloadHash,
    msgType: MessageType.Acknowledgment,
    seqNum: packet.seqNum,
    seqLen: packet.seqLen,
    checksum: 0,
    optionalData: normalizePayload(ackPayload) ?? new TextEncoder().encode("ack"),
  };
}

function normalizeResponses(
  packet: LevisPacket,
  response: LevisBridgePacketResponse | null,
  ackPayload?: string | Uint8Array,
): LevisPacket[] {
  const resolved = response ?? defaultAck(packet, ackPayload);
  return Array.isArray(resolved) ? resolved : [resolved];
}

export async function createLevisBridge(options: LevisBridgeOptions = {}): Promise<LevisBridgeServer> {
  const wss = new WebSocketServer({
    host: options.host ?? "127.0.0.1",
    port: options.port ?? 8080,
  });
  const logger = options.logger ?? console;

  wss.on("connection", (socket: WebSocket) => {
    socket.on("message", async (raw: RawData, isBinary: boolean) => {
      if (!isBinary) return;

      try {
        const packet = decodePacket(toUint8Array(raw));
        const responses = normalizeResponses(packet, await options.onPacket?.(packet), options.ackPayload);
        for (const response of responses) {
          socket.send(encodePacket(response));
        }
      } catch (error) {
        logger.error("levis-bridge packet handling failed", error);
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    wss.once("listening", () => resolve());
    wss.once("error", reject);
  });

  const address = wss.address();
  if (!address || typeof address === "string") {
    throw new Error("unable to determine bridge address");
  }

  logger.log(`levis-bridge listening on ws://${options.host ?? "127.0.0.1"}:${address.port}`);

  return {
    get port() {
      return address.port;
    },
    close() {
      return new Promise<void>((resolve, reject) => {
        wss.close((error?: Error) => (error ? reject(error) : resolve()));
      });
    },
  };
}
