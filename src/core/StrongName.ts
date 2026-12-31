// Strong name keys (VS "Signing" page): .snk generation without sn.exe (RSA PRIVATEKEYBLOB like sn -k), reading the
// public key of .snk files (private key pair, public key blob or bare PUBLICKEYBLOB) and the public key token.
// No vscode import: unit tested.
import * as crypto from 'crypto';

const CALG_RSA_SIGN = 0x2400;
const CALG_SHA1 = 0x8004;
const RSA1 = 0x31415352;
const RSA2 = 0x32415352;

function littleEndian(base64url: string, length: number): Buffer {
  const bigEndian = Buffer.from(base64url, 'base64url');
  const trimmed = bigEndian.length > length && bigEndian[0] === 0 ? bigEndian.subarray(bigEndian.length - length) : bigEndian;
  const result = Buffer.alloc(length);
  for (let i = 0; i < trimmed.length; i++) result[i] = trimmed[trimmed.length - 1 - i];
  return result;
}

function exponentOf(base64url: string): number {
  return Buffer.from(base64url, 'base64url').reduce((value, byte) => value * 256 + byte, 0);
}

/** A new key pair in the .snk format (PRIVATEKEYBLOB, CALG_RSA_SIGN), like sn.exe -k. */
export function createStrongNameKey(bits = 1024): Buffer {
  if (bits % 16 !== 0 || bits < 384) throw new Error(`Invalid key size ${bits}.`);
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: bits, publicExponent: 0x10001 });
  const jwk = privateKey.export({ format: 'jwk' }) as Record<string, string>;
  const header = Buffer.alloc(20);
  header.writeUInt8(0x07, 0);
  header.writeUInt8(0x02, 1);
  header.writeUInt16LE(0, 2);
  header.writeUInt32LE(CALG_RSA_SIGN, 4);
  header.writeUInt32LE(RSA2, 8);
  header.writeUInt32LE(bits, 12);
  header.writeUInt32LE(exponentOf(jwk.e), 16);
  const half = bits / 16;
  return Buffer.concat([header, littleEndian(jwk.n, bits / 8), littleEndian(jwk.p, half), littleEndian(jwk.q, half),
    littleEndian(jwk.dp, half), littleEndian(jwk.dq, half), littleEndian(jwk.qi, half), littleEndian(jwk.d, bits / 8)]);
}

export interface StrongNameKey {
  /** true when the file holds the private key (a delay-signed build only needs the public key). */
  hasPrivateKey: boolean;
  bits: number;
  /** The strong name public key blob (SigAlgID, HashAlgID, cbPublicKey, PUBLICKEYBLOB), as in the assembly manifest. */
  publicKey: Buffer;
  token: Buffer;
}

function publicKeyBlob(bits: number, exponent: number, modulus: Buffer, hashAlg = CALG_SHA1): Buffer {
  const header = Buffer.alloc(32);
  header.writeUInt32LE(CALG_RSA_SIGN, 0);
  header.writeUInt32LE(hashAlg, 4);
  header.writeUInt32LE(20 + modulus.length, 8);
  header.writeUInt8(0x06, 12);
  header.writeUInt8(0x02, 13);
  header.writeUInt16LE(0, 14);
  header.writeUInt32LE(CALG_RSA_SIGN, 16);
  header.writeUInt32LE(RSA1, 20);
  header.writeUInt32LE(bits, 24);
  header.writeUInt32LE(exponent, 28);
  return Buffer.concat([header, modulus]);
}

export function publicKeyToken(publicKey: Buffer): Buffer {
  return Buffer.from(crypto.createHash('sha1').update(publicKey).digest().subarray(-8)).reverse();
}

/** Builds the strong name public key blob from an RSA public key given big-endian (modulus, exponent). */
export function publicKeyFromRsa(modulusBigEndian: Buffer, exponent: number): StrongNameKey {
  const modulus = Buffer.from(modulusBigEndian[0] === 0 ? modulusBigEndian.subarray(1) : modulusBigEndian).reverse();
  const publicKey = publicKeyBlob(modulus.length * 8, exponent, modulus);
  return { hasPrivateKey: false, bits: modulus.length * 8, publicKey, token: publicKeyToken(publicKey) };
}

/** Reads a .snk file: a key pair (sn -k), a public key blob (sn -p) or a bare CryptoAPI PUBLICKEYBLOB. */
export function readStrongNameKey(data: Buffer): StrongNameKey {
  const invalid = () => new Error('The file is not a valid strong name key.');
  if (data.length < 20) throw invalid();
  if (data.readUInt32LE(0) === CALG_RSA_SIGN || (data.length >= 12 && data.readUInt32LE(8) === data.length - 12 && data[12] === 0x06)) {
    const blob = data.subarray(12);
    if (blob.length < 20 || blob[0] !== 0x06 || blob.readUInt32LE(8) !== RSA1) throw invalid();
    return { hasPrivateKey: false, bits: blob.readUInt32LE(12), publicKey: Buffer.from(data), token: publicKeyToken(data) };
  }
  const type = data[0];
  const magic = data.readUInt32LE(8);
  if ((type !== 0x07 || magic !== RSA2) && (type !== 0x06 || magic !== RSA1)) throw invalid();
  const bits = data.readUInt32LE(12);
  const exponent = data.readUInt32LE(16);
  const modulus = data.subarray(20, 20 + bits / 8);
  if (modulus.length !== bits / 8) throw invalid();
  const publicKey = publicKeyBlob(bits, exponent, modulus);
  return { hasPrivateKey: type === 0x07, bits, publicKey, token: publicKeyToken(publicKey) };
}

export function hex(data: Buffer): string {
  return data.toString('hex');
}
