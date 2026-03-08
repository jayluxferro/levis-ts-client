export function internetChecksum16(data: Uint8Array): number {
  let sum = 0;
  let i = 0;

  while (i + 1 < data.length) {
    sum += (data[i] << 8) | data[i + 1];
    i += 2;
  }

  if (i < data.length) {
    sum += data[i] << 8;
  }

  while (sum >> 16) {
    sum = (sum & 0xffff) + (sum >> 16);
  }

  return (~sum) & 0xffff;
}
