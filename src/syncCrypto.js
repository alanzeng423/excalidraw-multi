/**
 * Zero-knowledge E2EE cryptography primitives for Personal Cloud Sync.
 *
 * From a single 256-bit Sync Key (`emk1_<base64url>`), we derive 4 isolated subkeys via HKDF-SHA256:
 *   1. vaultId   (128-bit hex)       — Durable Object namespace routing ID
 *   2. authToken (256-bit base64url) — Bearer token sent to server (server only compares SHA-256(authToken))
 *   3. encKey    (AES-GCM-256)       — Non-extractable CryptoKey; NEVER leaves the browser
 *   4. blobIdKey (HMAC-SHA256)       — Non-extractable CryptoKey for keyed content-addressed blob deduplication
 *
 * Works identically in browsers (WebCrypto) and Node.js >= 20 (`globalThis.crypto.subtle`).
 */

const SYNC_KEY_PREFIX = "emk1_";
const HKDF_SALT = new TextEncoder().encode("excalidraw-multi:sync-salt:v1");
const INFO_VAULT_ID = new TextEncoder().encode("excalidraw-multi:vault-id:v1");
const INFO_AUTH_TOKEN = new TextEncoder().encode("excalidraw-multi:auth-token:v1");
const INFO_ENC_KEY = new TextEncoder().encode("excalidraw-multi:e2ee-aes256:v1");
const INFO_BLOB_KEY = new TextEncoder().encode("excalidraw-multi:blob-hmac:v1");

const BLOB_MAGIC = new Uint8Array([0x45, 0x4d, 0x01, 0x00]); // "EM\x01\x00"
const IV_BYTES = 12;

export function bytesToBase64(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < arr.length; i += chunk) {
    bin += String.fromCharCode(...arr.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export function base64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

export function bytesToBase64Url(bytes) {
  return bytesToBase64(bytes)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

export function base64UrlToBytes(b64url) {
  const cleaned = String(b64url || "").trim();
  const pad = "=".repeat((4 - (cleaned.length % 4)) % 4);
  const b64 = cleaned.replace(/-/g, "+").replace(/_/g, "/") + pad;
  return base64ToBytes(b64);
}

export function bytesToHex(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let out = "";
  for (let i = 0; i < arr.length; i += 1) {
    out += arr[i].toString(16).padStart(2, "0");
  }
  return out;
}

export async function sha256Hex(input) {
  const data =
    typeof input === "string"
      ? new TextEncoder().encode(input)
      : input instanceof Uint8Array
        ? input
        : new Uint8Array(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return bytesToHex(new Uint8Array(digest));
}

/**
 * Generates a fresh 256-bit Sync Key (`emk1_<43 base64url chars>`).
 */
export function generateSyncKey() {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  return `${SYNC_KEY_PREFIX}${bytesToBase64Url(raw)}`;
}

/**
 * Normalizes and validates a Sync Key string, returning its raw 32 bytes.
 */
export function parseSyncKey(rawKey) {
  const cleaned = String(rawKey || "")
    .trim()
    .replace(/\s+/g, "");
  if (!cleaned.startsWith(SYNC_KEY_PREFIX)) {
    throw new Error("Invalid Sync Key format (must start with emk1_).");
  }
  const body = cleaned.slice(SYNC_KEY_PREFIX.length);
  if (!/^[A-Za-z0-9_-]{43}$/.test(body)) {
    throw new Error("Invalid Sync Key length or characters.");
  }
  const bytes = base64UrlToBytes(body);
  if (bytes.length !== 32) {
    throw new Error("Invalid Sync Key entropy (expected 256-bit key).");
  }
  return { normalized: `${SYNC_KEY_PREFIX}${body}`, rawBytes: bytes };
}

/**
 * Derives isolated vault identity, server auth token, non-extractable AES-GCM-256 key,
 * and non-extractable HMAC-SHA256 blob key from a Sync Key.
 */
export async function deriveVaultKeys(syncKeyStr) {
  const { normalized, rawBytes } = parseSyncKey(syncKeyStr);

  const baseKey = await crypto.subtle.importKey(
    "raw",
    rawBytes,
    { name: "HKDF" },
    false,
    ["deriveBits", "deriveKey"]
  );

  const [vaultIdBits, authTokenBits, encKey, blobIdKey] = await Promise.all([
    crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: HKDF_SALT, info: INFO_VAULT_ID },
      baseKey,
      128
    ),
    crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: HKDF_SALT, info: INFO_AUTH_TOKEN },
      baseKey,
      256
    ),
    crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt: HKDF_SALT, info: INFO_ENC_KEY },
      baseKey,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    ),
    crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt: HKDF_SALT, info: INFO_BLOB_KEY },
      baseKey,
      { name: "HMAC", hash: "SHA-256", length: 256 },
      false,
      ["sign"]
    ),
  ]);

  const vaultId = bytesToHex(new Uint8Array(vaultIdBits));
  const authToken = bytesToBase64Url(new Uint8Array(authTokenBits));
  const authHash = await sha256Hex(authToken);

  return {
    normalizedKey: normalized,
    vaultId,
    authToken,
    authHash,
    allowedVaultEntry: `${vaultId}:${authHash}`,
    encKey,
    blobIdKey,
  };
}

function encodeAad(aad) {
  if (!aad) return undefined;
  return typeof aad === "string"
    ? new TextEncoder().encode(aad)
    : aad instanceof Uint8Array
      ? aad
      : new Uint8Array(aad);
}

/**
 * Encrypts any JSON-serializable object into compact `"v1.<ivB64>.<cipherB64>"`.
 */
export async function encryptJson(encKey, value, aad = "") {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const plain = new TextEncoder().encode(JSON.stringify(value));
  const additionalData = encodeAad(aad);
  const algo = additionalData
    ? { name: "AES-GCM", iv, additionalData }
    : { name: "AES-GCM", iv };
  const cipherBuf = await crypto.subtle.encrypt(algo, encKey, plain);
  return `v1.${bytesToBase64(iv)}.${bytesToBase64(new Uint8Array(cipherBuf))}`;
}

/**
 * Decrypts a `"v1.<ivB64>.<cipherB64>"` record back to a JS value.
 */
export async function decryptJson(encKey, packet, aad = "") {
  if (typeof packet !== "string" || !packet.startsWith("v1.")) {
    throw new Error("Unsupported encrypted packet format.");
  }
  const parts = packet.split(".");
  if (parts.length !== 3) {
    throw new Error("Malformed encrypted packet.");
  }
  const iv = base64ToBytes(parts[1]);
  const cipher = base64ToBytes(parts[2]);
  if (iv.length !== IV_BYTES) {
    throw new Error("Invalid AES-GCM IV length.");
  }
  const additionalData = encodeAad(aad);
  const algo = additionalData
    ? { name: "AES-GCM", iv, additionalData }
    : { name: "AES-GCM", iv };
  const plainBuf = await crypto.subtle.decrypt(algo, encKey, cipher);
  return JSON.parse(new TextDecoder().decode(plainBuf));
}

/**
 * Computes a vault-scoped deterministic content hash for deduplicating binary assets
 * (images, rendered PDF pages) without leaking plaintext hashes to the server.
 */
export async function computeBlobHash(blobIdKey, plaintextBytes) {
  const data =
    typeof plaintextBytes === "string"
      ? new TextEncoder().encode(plaintextBytes)
      : plaintextBytes instanceof Uint8Array
        ? plaintextBytes
        : new Uint8Array(plaintextBytes);
  const sig = await crypto.subtle.sign("HMAC", blobIdKey, data);
  return bytesToHex(new Uint8Array(sig));
}

/**
 * Encrypts binary bytes into `[4-byte magic][12-byte IV][AES-GCM ciphertext]`.
 */
export async function encryptBlobBytes(encKey, plaintextBytes, aad = "") {
  const data =
    typeof plaintextBytes === "string"
      ? new TextEncoder().encode(plaintextBytes)
      : plaintextBytes instanceof Uint8Array
        ? plaintextBytes
        : new Uint8Array(plaintextBytes);
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const additionalData = encodeAad(aad);
  const algo = additionalData
    ? { name: "AES-GCM", iv, additionalData }
    : { name: "AES-GCM", iv };
  const cipherBuf = await crypto.subtle.encrypt(algo, encKey, data);
  const cipher = new Uint8Array(cipherBuf);
  const out = new Uint8Array(BLOB_MAGIC.length + IV_BYTES + cipher.length);
  out.set(BLOB_MAGIC, 0);
  out.set(iv, BLOB_MAGIC.length);
  out.set(cipher, BLOB_MAGIC.length + IV_BYTES);
  return out;
}

/**
 * Decrypts a binary blob packet back to plaintext Uint8Array.
 */
export async function decryptBlobBytes(encKey, packetBytes, aad = "") {
  const arr =
    packetBytes instanceof Uint8Array ? packetBytes : new Uint8Array(packetBytes);
  if (arr.length <= BLOB_MAGIC.length + IV_BYTES) {
    throw new Error("Encrypted blob packet is too short.");
  }
  for (let i = 0; i < BLOB_MAGIC.length; i += 1) {
    if (arr[i] !== BLOB_MAGIC[i]) {
      throw new Error("Invalid encrypted blob header.");
    }
  }
  const iv = arr.subarray(BLOB_MAGIC.length, BLOB_MAGIC.length + IV_BYTES);
  const cipher = arr.subarray(BLOB_MAGIC.length + IV_BYTES);
  const additionalData = encodeAad(aad);
  const algo = additionalData
    ? { name: "AES-GCM", iv, additionalData }
    : { name: "AES-GCM", iv };
  const plainBuf = await crypto.subtle.decrypt(algo, encKey, cipher);
  return new Uint8Array(plainBuf);
}

/**
 * AAD builders so ciphertext from one entity/board/blob cannot be replayed into another slot.
 */
export const buildAad = {
  entity: (vaultId, kind, id) => `${vaultId}:entity:${kind}:${id}`,
  element: (vaultId, boardId, elementId) => `${vaultId}:el:${boardId}:${elementId}`,
  appState: (vaultId, boardId) => `${vaultId}:state:${boardId}`,
  snapshot: (vaultId, boardId, snapshotId) => `${vaultId}:snap:${boardId}:${snapshotId}`,
  blob: (vaultId, blobHash) => `${vaultId}:blob:${blobHash}`,
};
