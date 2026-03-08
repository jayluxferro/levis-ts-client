export enum MessageType {
  DiscoveryRequest = 0,
  DiscoveryResponse = 1,
  Request = 2,
  Response = 3,
  Acknowledgment = 4,
}

export interface LevisPacket {
  ndnPayloadHash: Uint8Array; // 28 bytes (Blake2b-224 output)
  msgType: MessageType;
  seqNum: number;
  seqLen: number;
  checksum: number;
  optionalData?: Uint8Array;
}

export interface FragmentOptions {
  mtu?: number;
  headerBytes?: number;
}
