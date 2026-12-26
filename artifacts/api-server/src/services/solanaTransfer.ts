/**
 * Minimal native SOL transfer builder
 * ===================================
 * Builds and signs a legacy Solana transaction containing exactly one System
 * Program transfer. It is deliberately tiny and dependency-free so every byte
 * that moves caller rewards can be read and tested here. Nothing in this file
 * talks to the network or reads the environment.
 */

import {
  createPrivateKey,
  createPublicKey,
  sign as signDetached,
  verify as verifyDetached,
  type KeyObject,
} from "node:crypto";

export const LAMPORTS_PER_SOL = 1_000_000_000;
/** Base fee for a one-signature transaction with no priority fee. */
export const TRANSFER_FEE_LAMPORTS = 5_000;
/** Rent-exempt minimum for a zero-data system account. */
export const RENT_EXEMPT_MINIMUM_LAMPORTS = 890_880;

const BASE58_ALPHABET =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const PKCS8_ED25519_PREFIX = Buffer.from(
  "302e020100300506032b657004220420",
  "hex",
);
const SYSTEM_PROGRAM_ID = Buffer.alloc(32);
const SYSTEM_TRANSFER_INSTRUCTION = 2;
const MAX_TRANSFER_LAMPORTS = Number.MAX_SAFE_INTEGER;

export function encodeBase58(bytes: Uint8Array): string {
  let integer = 0n;
  for (const byte of bytes) integer = (integer << 8n) | BigInt(byte);
  let encoded = "";
  while (integer > 0n) {
    encoded = BASE58_ALPHABET[Number(integer % 58n)] + encoded;
    integer /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    encoded = "1" + encoded;
  }
  return encoded;
}

export function decodeBase58(value: string): Buffer | null {
  if (!value || !/^[1-9A-HJ-NP-Za-km-z]+$/.test(value)) return null;
  let integer = 0n;
  for (const character of value) {
    integer = integer * 58n + BigInt(BASE58_ALPHABET.indexOf(character));
  }
  const bytes: number[] = [];
  while (integer > 0n) {
    bytes.unshift(Number(integer & 0xffn));
    integer >>= 8n;
  }
  const leadingZeroBytes = value.match(/^1+/)?.[0].length ?? 0;
  return Buffer.from([...Array<number>(leadingZeroBytes).fill(0), ...bytes]);
}

/** A 32-byte base58 address. Does not prove anyone holds the key. */
export function decodeAddress(address: string): Buffer | null {
  if (address.length < 32 || address.length > 44) return null;
  const decoded = decodeBase58(address);
  return decoded && decoded.length === 32 ? decoded : null;
}

export interface PayoutSigner {
  /** Base58 public address of the paying wallet. */
  readonly address: string;
  sign(message: Uint8Array): Buffer;
}

function parseSecretKeyBytes(raw: string): Buffer | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (
        !Array.isArray(parsed) ||
        !parsed.every(
          (value) => Number.isInteger(value) && value >= 0 && value <= 255,
        )
      ) {
        return null;
      }
      return Buffer.from(parsed as number[]);
    } catch {
      return null;
    }
  }
  return decodeBase58(trimmed);
}

/**
 * Loads a signer from a standard 64-byte Solana secret key (seed followed by
 * public key), given either as base58 or as a JSON byte array. Errors never
 * include any part of the key.
 */
export function loadPayoutSigner(rawSecretKey: string): PayoutSigner {
  const secret = parseSecretKeyBytes(rawSecretKey);
  if (!secret || secret.length !== 64) {
    throw new Error(
      "Payout wallet secret key must be a 64-byte Solana secret key (base58 or JSON byte array).",
    );
  }
  const seed = secret.subarray(0, 32);
  const embeddedPublicKey = secret.subarray(32);
  let privateKey: KeyObject;
  let publicKeyBytes: Buffer;
  try {
    privateKey = createPrivateKey({
      key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]),
      format: "der",
      type: "pkcs8",
    });
    publicKeyBytes = Buffer.from(
      createPublicKey(privateKey)
        .export({ format: "der", type: "spki" })
        .subarray(-32),
    );
  } catch {
    throw new Error("Payout wallet secret key could not be loaded.");
  }
  if (!publicKeyBytes.equals(embeddedPublicKey)) {
    throw new Error(
      "Payout wallet secret key is inconsistent: its public half does not match its seed.",
    );
  }
  const publicKey = createPublicKey(privateKey);
  return {
    address: encodeBase58(publicKeyBytes),
    sign(message: Uint8Array): Buffer {
      const signature = signDetached(null, message, privateKey);
      if (
        signature.length !== 64 ||
        !verifyDetached(null, message, publicKey, signature)
      ) {
        throw new Error("Payout wallet produced an invalid signature.");
      }
      return signature;
    },
  };
}

function encodeShortVec(length: number): Buffer {
  const bytes: number[] = [];
  let remaining = length;
  for (;;) {
    const byte = remaining & 0x7f;
    remaining >>= 7;
    if (remaining === 0) {
      bytes.push(byte);
      break;
    }
    bytes.push(byte | 0x80);
  }
  return Buffer.from(bytes);
}

function decodeShortVec(
  buffer: Buffer,
  offset: number,
): { value: number; next: number } {
  let value = 0;
  let shift = 0;
  let cursor = offset;
  for (;;) {
    const byte = buffer[cursor];
    if (byte === undefined) throw new Error("Transaction is truncated.");
    cursor += 1;
    value |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) break;
    shift += 7;
    if (shift > 14) throw new Error("Transaction length prefix is invalid.");
  }
  return { value, next: cursor };
}

export interface SignedTransfer {
  /** Base58 transaction signature; known before the transaction is sent. */
  signature: string;
  /** Wire-format transaction, base64 encoded for `sendTransaction`. */
  base64: string;
}

export interface DecodedTransfer {
  payer: string;
  recipient: string;
  lamports: number;
  recentBlockhash: string;
  signature: string;
}

/**
 * Builds and signs `payer -> recipient` for an exact number of lamports.
 * Refuses anything that is not a plain, positive, whole-lamport transfer to a
 * different, non-program address.
 */
export function buildTransferTransaction(input: {
  signer: PayoutSigner;
  recipient: string;
  lamports: number;
  recentBlockhash: string;
}): SignedTransfer {
  const { signer, recipient, lamports, recentBlockhash } = input;
  if (
    !Number.isSafeInteger(lamports) ||
    lamports <= 0 ||
    lamports > MAX_TRANSFER_LAMPORTS
  ) {
    throw new Error("Transfer amount must be a positive whole number of lamports.");
  }
  const payerKey = decodeAddress(signer.address);
  const recipientKey = decodeAddress(recipient);
  const blockhash = decodeAddress(recentBlockhash);
  if (!payerKey) throw new Error("Payout wallet address is invalid.");
  if (!recipientKey) throw new Error("Recipient address is invalid.");
  if (!blockhash) throw new Error("Recent blockhash is invalid.");
  if (recipientKey.equals(payerKey)) {
    throw new Error("Recipient must differ from the payout wallet.");
  }
  if (recipientKey.equals(SYSTEM_PROGRAM_ID)) {
    throw new Error("Recipient cannot be the System Program.");
  }

  const data = Buffer.alloc(12);
  data.writeUInt32LE(SYSTEM_TRANSFER_INSTRUCTION, 0);
  data.writeBigUInt64LE(BigInt(lamports), 4);

  const message = Buffer.concat([
    // Header: one required signature, no read-only signed accounts, one
    // read-only unsigned account (the System Program).
    Buffer.from([1, 0, 1]),
    encodeShortVec(3),
    payerKey,
    recipientKey,
    SYSTEM_PROGRAM_ID,
    blockhash,
    encodeShortVec(1),
    Buffer.from([2]), // program id index
    encodeShortVec(2),
    Buffer.from([0, 1]), // from, to
    encodeShortVec(data.length),
    data,
  ]);

  const signature = signer.sign(message);
  const wire = Buffer.concat([encodeShortVec(1), signature, message]);
  return { signature: encodeBase58(signature), base64: wire.toString("base64") };
}

/**
 * Independently parses a wire transaction and returns its fields only when it
 * is exactly one System transfer. Used as a last check before broadcasting.
 */
export function decodeTransferTransaction(base64: string): DecodedTransfer {
  const wire = Buffer.from(base64, "base64");
  const signatureCount = decodeShortVec(wire, 0);
  if (signatureCount.value !== 1) {
    throw new Error("Transaction must carry exactly one signature.");
  }
  let cursor = signatureCount.next;
  const signature = wire.subarray(cursor, cursor + 64);
  cursor += 64;
  const messageStart = cursor;
  const header = wire.subarray(cursor, cursor + 3);
  cursor += 3;
  if (header.length !== 3 || header[0] !== 1 || header[1] !== 0 || header[2] !== 1) {
    throw new Error("Transaction header is not a single-signer transfer.");
  }
  const keyCount = decodeShortVec(wire, cursor);
  cursor = keyCount.next;
  if (keyCount.value !== 3) {
    throw new Error("Transaction must reference exactly three accounts.");
  }
  const payer = wire.subarray(cursor, cursor + 32);
  const recipient = wire.subarray(cursor + 32, cursor + 64);
  const program = wire.subarray(cursor + 64, cursor + 96);
  cursor += 96;
  const blockhash = wire.subarray(cursor, cursor + 32);
  cursor += 32;
  if (blockhash.length !== 32 || !program.equals(SYSTEM_PROGRAM_ID)) {
    throw new Error("Transaction does not call the System Program.");
  }
  const instructionCount = decodeShortVec(wire, cursor);
  cursor = instructionCount.next;
  if (instructionCount.value !== 1) {
    throw new Error("Transaction must contain exactly one instruction.");
  }
  if (wire[cursor] !== 2) {
    throw new Error("Instruction does not target the System Program.");
  }
  cursor += 1;
  const accountCount = decodeShortVec(wire, cursor);
  cursor = accountCount.next;
  if (
    accountCount.value !== 2 ||
    wire[cursor] !== 0 ||
    wire[cursor + 1] !== 1
  ) {
    throw new Error("Instruction accounts are not payer then recipient.");
  }
  cursor += 2;
  const dataLength = decodeShortVec(wire, cursor);
  cursor = dataLength.next;
  if (dataLength.value !== 12 || wire.length !== cursor + 12) {
    throw new Error("Instruction data is not a System transfer.");
  }
  if (wire.readUInt32LE(cursor) !== SYSTEM_TRANSFER_INSTRUCTION) {
    throw new Error("Instruction is not a System transfer.");
  }
  const lamports = wire.readBigUInt64LE(cursor + 4);
  if (lamports > BigInt(MAX_TRANSFER_LAMPORTS)) {
    throw new Error("Transfer amount is out of range.");
  }
  const payerPublicKey = createPublicKey({
    key: Buffer.concat([
      Buffer.from("302a300506032b6570032100", "hex"),
      payer,
    ]),
    format: "der",
    type: "spki",
  });
  if (
    !verifyDetached(null, wire.subarray(messageStart), payerPublicKey, signature)
  ) {
    throw new Error("Transaction signature does not verify.");
  }
  return {
    payer: encodeBase58(payer),
    recipient: encodeBase58(recipient),
    lamports: Number(lamports),
    recentBlockhash: encodeBase58(blockhash),
    signature: encodeBase58(signature),
  };
}
