import { blake2b224 } from "./hash.js";
import { encodePacket } from "./codec.js";
import { MessageType } from "./types.js";

export interface LevisClientOptions {
  url: string; // ws:// or wss:// gateway/bridge
}

export class LevisBrowserClient {
  private ws?: WebSocket;
  constructor(private readonly opts: LevisClientOptions) {}

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.opts.url);
      ws.binaryType = "arraybuffer";
      ws.onopen = () => {
        this.ws = ws;
        resolve();
      };
      ws.onerror = () => reject(new Error("websocket connection failed"));
    });
  }

  async sendInterest(interest: string, data?: Uint8Array): Promise<void> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error("not connected");
    }
    const hash = await blake2b224(interest);
    const packet = encodePacket({
      ndnPayloadHash: hash,
      msgType: MessageType.Request,
      seqNum: 0,
      seqLen: 1,
      checksum: 0,
      optionalData: data,
    });
    this.ws.send(packet);
  }

  close(): void {
    this.ws?.close();
    this.ws = undefined;
  }
}
