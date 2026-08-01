import { createSocket } from "node:dgram";
import type { RemoteInfo } from "node:dgram";
import { decodePacket, encodePacket } from "../codec.js";
import type { LevisPacket } from "../types.js";

export interface UdpTransportConfig {
  multicastAddress?: string;
  port: number;
  bindAddress?: string;
}

export class UdpTransport {
  private multicastAddress: string;
  private port: number;
  private bindAddress: string;
  private socket = createSocket({ type: "udp4", reuseAddr: true });
  private handlers: Array<(packet: LevisPacket, rinfo: RemoteInfo) => void> = [];

  constructor(config: UdpTransportConfig) {
    this.multicastAddress = config.multicastAddress ?? "224.0.0.1";
    this.port = config.port;
    this.bindAddress = config.bindAddress ?? "0.0.0.0";
  }

  bind(): Promise<void> {
    return new Promise((resolve) => {
      this.socket.bind(this.port, this.bindAddress, () => {
        this.socket.addMembership(this.multicastAddress, this.bindAddress);
        this.socket.on("message", (msg: Buffer, rinfo: RemoteInfo) => {
          try {
            const packet = decodePacket(new Uint8Array(msg));
            for (const handler of this.handlers) {
              handler(packet, rinfo);
            }
          } catch {
            // Ignore malformed packets on the wire.
          }
        });
        resolve();
      });
    });
  }

  send(packet: LevisPacket): Promise<void> {
    const wire = encodePacket(packet);
    return new Promise((resolve, reject) => {
      this.socket.send(wire, this.port, this.multicastAddress, (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }

  onPacket(callback: (packet: LevisPacket, rinfo: RemoteInfo) => void): void {
    this.handlers.push(callback);
  }

  close(): Promise<void> {
    return new Promise((resolve) => {
      try {
        this.socket.dropMembership(this.multicastAddress, this.bindAddress);
      } catch {
        // Best-effort cleanup.
      }
      this.socket.close(() => resolve());
    });
  }
}
