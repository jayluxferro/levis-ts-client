import { encodePacket } from "./codec.js";
import { blake2b224 } from "./hash.js";
import type { LevisPacket } from "./types.js";
import { MessageType } from "./types.js";

const FLOW_CONTROL_TYPES = new Set([
  MessageType.Request,
  MessageType.Response,
  MessageType.Acknowledgment,
]);

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();

function parsePayload(packet: LevisPacket): Record<string, unknown> {
  if (!packet.optionalData || packet.optionalData.length === 0) return {};
  const json = textDecoder.decode(packet.optionalData);
  const parsed = JSON.parse(json);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Packet payload must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}

function flowIdentity(packet: LevisPacket): string | null {
  if (!FLOW_CONTROL_TYPES.has(packet.msgType)) return null;
  const payload = parsePayload(packet);
  const id = payload["flow_id"];
  if (typeof id !== "string" || !id) {
    const kindName = MessageType[packet.msgType] ?? `type ${packet.msgType}`;
    throw new Error(`${kindName} packet is missing a flow identity`);
  }
  return id;
}

async function requestFingerprint(packet: LevisPacket): Promise<string> {
  const wire = encodePacket(packet);
  const digest = await blake2b224(wire);
  return Array.from(digest).map(b => b.toString(16).padStart(2, "0")).join("");
}

function hashEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
export interface FlowStateConfig {
  timeoutSteps?: number;
  maxRetries?: number;
  completedCacheSize?: number;
}

export class FlowState {
  private lastRequestSeq: number | null = null;
  private activeFlowId: string | null = null;
  private activeRequestName: Uint8Array | null = null;
  private activeRequestFingerprint: string | null = null;
  private responseSeen = false;
  private _completed = false;
  private _timedOut = false;
  private timeoutSteps: number;
  private maxRetries: number;
  private completedCacheSize: number;
  private retryCount = 0;
  private lastActivityTick: number | null = null;
  private responseFingerprint: string | null = null;
  private completedFlowIds: string[] = [];

  constructor(config: FlowStateConfig = {}) {
    this.timeoutSteps = config.timeoutSteps ?? 3;
    this.maxRetries = config.maxRetries ?? 2;
    this.completedCacheSize = config.completedCacheSize ?? 8;
    if (this.completedCacheSize < 1) {
      throw new Error("completedCacheSize must be at least 1");
    }
  }

  get completed(): boolean { return this._completed; }
  get timedOut(): boolean { return this._timedOut; }

  status(): string {
    if (this._completed) return "completed";
    if (this._timedOut) return "timed_out";
    if (this.lastRequestSeq === null) return "idle";
    if (this.responseSeen) return "awaiting_ack";
    return "awaiting_response";
  }

  private touch(tick?: number): void {
    if (tick !== undefined) this.lastActivityTick = tick;
  }

  private hasExceededTimeoutWindow(tick?: number): boolean {
    return (
      tick !== undefined &&
      this.lastRequestSeq !== null &&
      !this._completed &&
      this.lastActivityTick !== null &&
      tick - this.lastActivityTick > this.timeoutSteps
    );
  }

  private ensureNotTimedOut(tick?: number): void {
    if (this.hasExceededTimeoutWindow(tick)) {
      this._timedOut = true;
      throw new TimeoutError("Active flow exceeded timeout window");
    }
  }

  private rejectCompletedReplay(flowId: string | null): void {
    if (flowId !== null && this.completedFlowIds.includes(flowId)) {
      throw new Error("Packet matches a completed flow identity replay");
    }
  }

  private rememberCompletedFlow(): void {
    if (this.activeFlowId === null) return;
    this.completedFlowIds.push(this.activeFlowId);
    while (this.completedFlowIds.length > this.completedCacheSize) {
      this.completedFlowIds.shift();
    }
  }

  private resetActiveFlow(): void {
    this.lastRequestSeq = null;
    this.activeFlowId = null;
    this.activeRequestName = null;
    this.activeRequestFingerprint = null;
    this.responseSeen = false;
    this._completed = false;
    this.retryCount = 0;
    this.lastActivityTick = null;
    this._timedOut = false;
    this.responseFingerprint = null;
  }

  private bindActiveRequest(packet: LevisPacket, flowId: string, fingerprint: string): void {
    this.lastRequestSeq = packet.seqNum;
    this.activeFlowId = flowId;
    this.activeRequestName = packet.ndnPayloadHash;
    this.activeRequestFingerprint = fingerprint;
  }

  private requireActiveRequestName(packet: LevisPacket): void {
    if (!this.activeRequestName || !hashEqual(packet.ndnPayloadHash, this.activeRequestName)) {
      const kindName = MessageType[packet.msgType] ?? `type ${packet.msgType}`;
      throw new Error(`${kindName} does not match the active request content name`);
    }
  }

  async observe(packet: LevisPacket, tick?: number): Promise<void> {
    // Discovery packets pass through with no state change.
    if (packet.msgType === MessageType.DiscoveryRequest ||
        packet.msgType === MessageType.DiscoveryResponse) {
      return;
    }

    const flowId = flowIdentity(packet);
    this.rejectCompletedReplay(flowId);

    if (packet.msgType === MessageType.Request) {
      if (this.lastRequestSeq !== null && !this._completed) {
        if (this._timedOut) {
          this.resetActiveFlow();
        } else if (
          packet.seqNum === this.lastRequestSeq &&
          flowId === this.activeFlowId
        ) {
          const fingerprint = await requestFingerprint(packet);
          if (fingerprint !== this.activeRequestFingerprint) {
            throw new Error(
              "Retransmitted request does not match the original request binding"
            );
          }
          if (this.responseSeen) {
            throw new Error(
              "Cannot retransmit request after the response arrived"
            );
          }
          if (this.retryCount >= this.maxRetries) {
            this._timedOut = true;
            throw new TimeoutError(
              "Retransmission budget exhausted for active request"
            );
          }
          this.retryCount++;
          this._timedOut = false;
          this.touch(tick);
          return;
        } else {
          throw new Error(
            "New request arrived before the prior flow completed"
          );
        }
      }

      const fingerprint = await requestFingerprint(packet);
      this.bindActiveRequest(packet, flowId!, fingerprint);
      this.responseSeen = false;
      this._completed = false;
      this.retryCount = 0;
      this._timedOut = false;
      this.responseFingerprint = null;
      this.touch(tick);
      return;
    }

    this.ensureNotTimedOut(tick);

    if (packet.msgType === MessageType.Response) {
      if (this.lastRequestSeq === null || packet.seqNum !== this.lastRequestSeq) {
        throw new Error("Response does not match an active request sequence");
      }
      if (flowId !== this.activeFlowId) {
        throw new Error("Response does not match the active flow identity");
      }
      this.requireActiveRequestName(packet);

      const fingerprint = await requestFingerprint(packet);
      if (this.responseSeen) {
        if (fingerprint !== this.responseFingerprint) {
          throw new Error(
            "Conflicting duplicate response does not match the active payload"
          );
        }
      } else {
        this.responseFingerprint = fingerprint;
      }
      this.responseSeen = true;
      this.touch(tick);
      return;
    }

    if (packet.msgType === MessageType.Acknowledgment) {
      if (this.lastRequestSeq === null || packet.seqNum !== this.lastRequestSeq) {
        throw new Error("Ack does not match the active request sequence");
      }
      if (flowId !== this.activeFlowId) {
        throw new Error("Ack does not match the active flow identity");
      }
      this.requireActiveRequestName(packet);
      if (!this.responseSeen) {
        throw new Error("Ack arrived before the active response");
      }
      this.rememberCompletedFlow();
      this._completed = true;
      this._timedOut = false;
      this.touch(tick);
      return;
    }

    throw new Error(`Unsupported flow observation type: ${packet.msgType}`);
  }

  forceTimeout(tick: number): void {
    this.ensureNotTimedOut(tick);
  }
}

export class TimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TimeoutError";
  }
}
