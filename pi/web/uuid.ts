// crypto.randomUUID needs HTTPS. A Pi accessed over plain LAN HTTP can still use
// crypto.getRandomValues to generate the request ID for firmware provisioning.
function requestId() {
  const crypto = globalThis.crypto;
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(bytes, (b, i) =>
    ([4, 6, 8, 10].includes(i) ? '-' : '') + b.toString(16).padStart(2, '0')
  ).join('');
}

export { requestId as 'crypto.randomUUID' };
