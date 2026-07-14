const encoder = new TextEncoder();

function cryptoProvider(): Crypto {
  const provider = globalThis.crypto;
  if (!provider?.subtle) {
    throw new Error("Web Crypto is unavailable");
  }
  return provider;
}

function bytesFromHex(value: string): Uint8Array<ArrayBuffer> | undefined {
  if (value.length % 2 !== 0 || !/^[0-9a-f]+$/u.test(value)) {
    return undefined;
  }

  const bytes = new Uint8Array(value.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

function hexFromBytes(value: ArrayBuffer): string {
  return Array.from(new Uint8Array(value), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function importHmacKey(secret: string, usage: "sign" | "verify"): Promise<CryptoKey> {
  return cryptoProvider().subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    [usage],
  );
}

export async function hmacSha256Hex(secret: string, value: string): Promise<string> {
  const key = await importHmacKey(secret, "sign");
  const digest = await cryptoProvider().subtle.sign("HMAC", key, encoder.encode(value));
  return hexFromBytes(digest);
}

export async function verifyHmacSha256Hex(
  secret: string,
  value: string,
  expectedHex: string,
): Promise<boolean> {
  const expected = bytesFromHex(expectedHex);
  if (!expected) {
    return false;
  }

  const key = await importHmacKey(secret, "verify");
  return cryptoProvider().subtle.verify("HMAC", key, expected, encoder.encode(value));
}

export function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  cryptoProvider().getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
