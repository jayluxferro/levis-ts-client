import { connect, createServer } from "node:net";
import type { Socket, Server } from "node:net";
import { decodePacket, encodePacket } from "../codec.js";
import type { LevisPacket } from "../types.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function frameEncode(packet: LevisPacket): Buffer {
  const wire = Buffer.from(encodePacket(packet));
  const len = Buffer.alloc(4);
  len.writeUint32BE(wire.length);
  return Buffer.concat([len, wire]);
}

function recvExact(sock: Socket, size: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let remaining = size;

    sock.once("close", () => reject(new Error("socket closed before frame complete")));
    sock.once("error", reject);

    function read() {
      if (remaining <= 0) {
        resolve(Buffer.concat(chunks));
        return;
      }
      const chunk = sock.read();
      if (chunk === null) {
        // No data buffered; the single 'readable' listener fires again when
        // more data arrives. Do NOT re-register here or a second listener
        // would consume the same buffered data on the next 'readable' event.
        return;
      }
      if (chunk.length > remaining) {
        chunks.push(chunk.subarray(0, remaining));
        const rest = chunk.subarray(remaining);
        if (rest.length > 0) sock.unshift(rest);
        resolve(Buffer.concat(chunks));
        return;
      }
      chunks.push(chunk as Buffer);
      remaining -= chunk.length;
      if (remaining > 0) {
        sock.once("readable", read);
      } else {
        resolve(Buffer.concat(chunks));
      }
    }

    sock.once("readable", read);
    // Kick off immediately if data already buffered.
    read();
  });
}

// ---------------------------------------------------------------------------
// TcpTransport (client)
// ---------------------------------------------------------------------------
export class TcpTransport {
  private sock: Socket | null = null;

  connect(host: string, port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      this.sock = connect({ host, port, noDelay: true }, () => resolve());
      this.sock.once("error", reject);
    });
  }

  async send(packet: LevisPacket): Promise<LevisPacket> {
    if (!this.sock) throw new Error("TcpTransport not connected");
    const frame = frameEncode(packet);
    this.sock.write(frame);

    const lenBuf = await recvExact(this.sock, 4);
    const size = lenBuf.readUint32BE();
    const wire = await recvExact(this.sock, size);
    return decodePacket(new Uint8Array(wire));
  }

  close(): void {
    if (this.sock) {
      this.sock.destroy();
      this.sock = null;
    }
  }
}

// ---------------------------------------------------------------------------
// TcpServer
// ---------------------------------------------------------------------------
type PacketHandler = (packet: LevisPacket) => LevisPacket | null;

export class TcpServer {
  private server: Server | null = null;
  private handlers: PacketHandler[] = [];

  listen(port: number, host = "0.0.0.0"): Promise<void> {
    return new Promise((resolve) => {
      this.server = createServer({ noDelay: true }, (sock) => {
        this.handleConnection(sock).catch(() => {});
      });
      this.server.listen(port, host, () => resolve());
    });
  }

  onPacket(handler: PacketHandler): void {
    this.handlers.push(handler);
  }

  close(): Promise<void> {
    return new Promise((resolve) => {
      if (this.server) {
        this.server.close(() => resolve());
      } else {
        resolve();
      }
    });
  }

  private async handleConnection(sock: Socket): Promise<void> {
    try {
      while (!sock.destroyed) {
        // Idle timeout: without a callback, Node only emits 'timeout' and
        // keeps the socket open, so a stalled frame would hang forever.
        sock.setTimeout(500, () => sock.destroy());
        let lenBuf: Buffer;
        try {
          lenBuf = await recvExact(sock, 4);
        } catch {
          break;
        }
        const size = lenBuf.readUint32BE();
        const wire = await recvExact(sock, size);
        const packet = decodePacket(new Uint8Array(wire));

        for (const handler of this.handlers) {
          const response = handler(packet);
          if (response) {
            sock.write(frameEncode(response));
          }
          break; // First handler wins.
        }
      }
    } catch {
      // Connection closed or errored.
    } finally {
      sock.destroy();
    }
  }
}
