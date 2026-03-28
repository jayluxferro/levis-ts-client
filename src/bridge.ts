import { WebSocketServer, type RawData, WebSocket } from "ws";

import { decodePacket, encodePacket } from "./codec.js";
import {
  createLegacyLiMPv1Ack,
  decodeLegacyLiMPv1Packet,
  encodeLegacyLiMPv1Packet,
  isLegacyLiMPv1RequestAckEchoSubset,
} from "./legacy-codec.js";
import type { LevisPacket } from "./types.js";
import { MessageType } from "./types.js";

export type LevisBridgePacketResponse = LevisPacket | LevisPacket[] | void;

export interface LevisBridgeCompatOptions {
  legacyGoLiMPv1RequestAckEcho?: boolean;
}

export interface LevisBridgeOptions {
  port?: number;
  host?: string;
  ackPayload?: string | Uint8Array;
  compat?: LevisBridgeCompatOptions;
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

const PINNED_LEGACY_LIMP_CONFIRMABLE_GET_HEX = "41ff7b2764617461273a2027277d";
const PINNED_LEGACY_LIMP_CAPTURE_HEX = new Set([
  PINNED_LEGACY_LIMP_CONFIRMABLE_GET_HEX,
  "65ff7b2764617461273a2027277d",
]);

function isPinnedLegacyLiMPFrame(bytes: Uint8Array, error: unknown): boolean {
  return error instanceof Error && error.message === "packet too short" && PINNED_LEGACY_LIMP_CAPTURE_HEX.has(Buffer.from(bytes).toString("hex"));
}

function maybeCreatePinnedLegacyLiMPCompatAck(
  bytes: Uint8Array,
  error: unknown,
  options: LevisBridgeOptions,
): Uint8Array | undefined {
  if (!(error instanceof Error) || error.message !== "packet too short") {
    return undefined;
  }

  if (!options.compat?.legacyGoLiMPv1RequestAckEcho) {
    return undefined;
  }

  if (Buffer.from(bytes).toString("hex") !== PINNED_LEGACY_LIMP_CONFIRMABLE_GET_HEX) {
    return undefined;
  }

  const legacyPacket = decodeLegacyLiMPv1Packet(bytes);
  if (!isLegacyLiMPv1RequestAckEchoSubset(legacyPacket)) {
    return undefined;
  }

  return encodeLegacyLiMPv1Packet(createLegacyLiMPv1Ack(legacyPacket));
}

export async function createLevisBridge(options: LevisBridgeOptions = {}): Promise<LevisBridgeServer> {
  const wss = new WebSocketServer({
    host: options.host ?? "127.0.0.1",
    port: options.port ?? 8080,
  });
  const logger = options.logger ?? console;
  const inflight = new Set<Promise<void>>();
  let closing = false;
  let closePromise: Promise<void> | undefined;

  wss.on("connection", (socket: WebSocket) => {
    let pending = Promise.resolve();

    socket.on("error", (error) => {
      logger.error("levis-bridge socket error", error);
    });

    socket.on("message", (raw: RawData, isBinary: boolean) => {
      if (!isBinary || closing) return;

      const bytes = toUint8Array(raw);
      const task = pending.catch(() => undefined).then(async () => {
        if (closing) {
          return;
        }

        try {
          const packet = decodePacket(bytes);
          const responses = normalizeResponses(packet, await options.onPacket?.(packet), options.ackPayload);
          if (closing || socket.readyState !== WebSocket.OPEN) {
            return;
          }
          for (const response of responses) {
            socket.send(encodePacket(response));
          }
        } catch (error) {
          const legacyCompatAck = maybeCreatePinnedLegacyLiMPCompatAck(bytes, error, options);
          if (legacyCompatAck) {
            if (closing || socket.readyState !== WebSocket.OPEN) {
              return;
            }
            socket.send(legacyCompatAck);
            return;
          }

          if (isPinnedLegacyLiMPFrame(bytes, error)) {
            logger.error(`levis-bridge rejected pinned legacy Go LiMP frame (2-byte header, ${bytes.length} total bytes)`);
            return;
          }
          logger.error("levis-bridge packet handling failed", error);
        }
      });

      pending = task;
      inflight.add(task);
      void task.finally(() => {
        inflight.delete(task);
      });
    });
  });

  await new Promise<void>((resolve, reject) => {
    const onListening = () => {
      wss.off("error", onError);
      resolve();
    };
    const onError = (error: Error) => {
      wss.off("listening", onListening);
      reject(error);
    };

    wss.once("listening", onListening);
    wss.once("error", onError);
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
      if (closePromise) {
        return closePromise;
      }

      closePromise = (async () => {
        closing = true;
        const closeServer = new Promise<void>((resolve, reject) => {
          wss.close((error?: Error) => (error ? reject(error) : resolve()));
        });
        for (const client of wss.clients) {
          client.terminate();
        }
        await Promise.allSettled(Array.from(inflight));
        await closeServer;
      })();

      return closePromise;
    },
  };
}
