import { randomUUID } from "node:crypto";
import { blake2b224 } from "./hash.js";
import type { LevisPacket } from "./types.js";
import { MessageType } from "./types.js";

const textEncoder = new TextEncoder();

/** Blake2b-224 hash of a human-readable content name. */
export async function contentHash(name: string): Promise<Uint8Array> {
  return blake2b224(name);
}

/** Generate a fresh runtime flow_id. */
export function newFlowId(): string {
  return `flow-${randomUUID().replace(/-/g, "")}`;
}

/** Deterministic fixture flow_id for testing. */
export function fixtureFlowId(seq: number, suffix = ""): string {
  return `flow-${seq}${suffix}`;
}

async function buildPacket(
  msgType: MessageType,
  name: string,
  seq: number,
  payload: Record<string, unknown>,
): Promise<LevisPacket> {
  const nameHash = await contentHash(name);
  const optionalData = textEncoder.encode(
    JSON.stringify(payload, Object.keys(payload).sort()),
  );
  return {
    ndnPayloadHash: nameHash,
    msgType,
    seqNum: seq,
    seqLen: 1,
    checksum: 0, // will be set by encodePacket
    optionalData,
  };
}

export async function buildDiscovery(
  name: string,
  seq = 0,
): Promise<LevisPacket> {
  return buildPacket(MessageType.DiscoveryRequest, name, seq, { probe: true });
}

export async function buildRequest(
  name: string,
  seq: number,
  interest: string,
  flowId?: string,
): Promise<LevisPacket> {
  return buildPacket(MessageType.Request, name, seq, {
    interest,
    flow_id: flowId ?? newFlowId(),
  });
}

export async function buildResponse(
  name: string,
  seq: number,
  data: string,
  flowId?: string,
): Promise<LevisPacket> {
  return buildPacket(MessageType.Response, name, seq, {
    data,
    flow_id: flowId ?? newFlowId(),
  });
}

export async function buildAck(
  name: string,
  seq: number,
  flowId?: string,
): Promise<LevisPacket> {
  return buildPacket(MessageType.Acknowledgment, name, seq, {
    ok: true,
    flow_id: flowId ?? newFlowId(),
  });
}
