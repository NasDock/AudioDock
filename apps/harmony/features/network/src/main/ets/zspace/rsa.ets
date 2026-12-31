import util from '@ohos.util';

/**
 * 极空间登录用的纯 ArkTS RSA PKCS#1 v1.5 加密。
 *
 * 与 packages/services/src/adapter/ugreen/rsa.ts 同算法，但不使用 BigInt：
 * 用 16 位分段大数（number[]）实现 Montgomery 模幂，避免 ArkTS 对 bigint 的支持差异。
 * 只支持「公钥 PEM/base64 → 模数/指数 → 单块加密」这一条登录路径。
 */

const LIMB_BASE: number = 65536;
const BASE64_ALPHABET: string = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

// ------------------------------------------------------------------ 编解码

function base64ToBytes(input: string): Uint8Array {
  const clean: string = input.replace(/[^A-Za-z0-9+/=]/g, '');
  const out: number[] = [];
  let buffer: number = 0;
  let bits: number = 0;
  for (let i = 0; i < clean.length; i++) {
    const ch: string = clean.charAt(i);
    if (ch === '=') break;
    const value: number = BASE64_ALPHABET.indexOf(ch);
    if (value < 0) continue;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >> bits) & 0xff);
    }
  }
  return new Uint8Array(out);
}

function bytesToBase64(bytes: Uint8Array): string {
  let out: string = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0: number = bytes[i];
    const has1: boolean = i + 1 < bytes.length;
    const has2: boolean = i + 2 < bytes.length;
    const b1: number = has1 ? bytes[i + 1] : 0;
    const b2: number = has2 ? bytes[i + 2] : 0;
    out += BASE64_ALPHABET.charAt(b0 >> 2);
    out += BASE64_ALPHABET.charAt(((b0 & 0x03) << 4) | (b1 >> 4));
    out += has1 ? BASE64_ALPHABET.charAt(((b1 & 0x0f) << 2) | (b2 >> 6)) : '=';
    out += has2 ? BASE64_ALPHABET.charAt(b2 & 0x3f) : '=';
  }
  return out;
}

/** PEM 是 ASCII 文本，无需完整 UTF-8 解码 */
function bytesToAscii(bytes: Uint8Array): string {
  let out: string = '';
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

/** 去掉 PEM 头尾并解 base64 */
function stripPemAndDecode(text: string): Uint8Array {
  const inner: string = text
    .replace(/-----BEGIN [A-Z ]+-----/g, '')
    .replace(/-----END [A-Z ]+-----/g, '');
  return base64ToBytes(inner);
}

// ------------------------------------------------------------------ DER 解析

interface DerElement {
  tag: number;
  start: number;
  length: number;
  next: number;
}

function readDerElement(der: Uint8Array, offset: number): DerElement {
  const tag: number = der[offset];
  let cursor: number = offset + 1;
  let length: number = der[cursor];
  if (length & 0x80) {
    const byteCount: number = length & 0x7f;
    length = 0;
    for (let i = 0; i < byteCount; i++) length = (length << 8) | der[cursor + 1 + i];
    cursor += byteCount;
  }
  cursor += 1;
  const next: number = cursor + length;
  return { tag: tag, start: cursor, length: length, next: next };
}

interface RsaKeyParts {
  modulus: Uint8Array;
  exponent: Uint8Array;
}

/**
 * 解析公钥：极空间 `/key/pub` 返回的 key 是 base64 编码的 PEM 文本
 * （标签写 RSA PUBLIC KEY，内容可能是 SPKI，也可能是直接 DER），这里都兼容。
 */
function parseRsaPublicKey(input: string): RsaKeyParts {
  const text: string = (input || '').trim();
  let der: Uint8Array = new Uint8Array(0);
  if (text.indexOf('-----BEGIN') >= 0) {
    der = stripPemAndDecode(text);
  } else {
    const first: Uint8Array = base64ToBytes(text);
    const asText: string = bytesToAscii(first);
    if (asText.indexOf('-----BEGIN') >= 0) {
      der = stripPemAndDecode(asText);
    } else {
      der = first;
    }
  }

  let seq: DerElement = readDerElement(der, 0);
  // X.509 SPKI：SEQUENCE { SEQUENCE { OID... }, BIT STRING { RSAPublicKey } }
  const firstEl: DerElement = readDerElement(der, seq.start);
  if (firstEl.tag === 0x30) {
    const secondEl: DerElement = readDerElement(der, firstEl.next);
    if (secondEl.tag === 0x03) {
      // BIT STRING 首字节是 unused-bits 计数
      seq = readDerElement(der, secondEl.start + 1);
    }
  }
  const modEl: DerElement = readDerElement(der, seq.start);
  const expEl: DerElement = readDerElement(der, modEl.next);

  let modStart: number = modEl.start;
  let modLen: number = modEl.length;
  if (modLen > 1 && der[modStart] === 0) {
    modStart += 1;
    modLen -= 1;
  }
  let expStart: number = expEl.start;
  let expLen: number = expEl.length;
  if (expLen > 1 && der[expStart] === 0) {
    expStart += 1;
    expLen -= 1;
  }
  const modulus: Uint8Array = der.subarray(modStart, modStart + modLen);
  const exponent: Uint8Array = der.subarray(expStart, expStart + expLen);
  return { modulus: modulus, exponent: exponent };
}

// ------------------------------------------------------------- 大数（16 位分段）

/** 大端字节 → 小端 16 位分段（固定 limbCount 个） */
function bytesToLimbs(bytes: Uint8Array, limbCount: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < limbCount; i++) out.push(0);
  for (let i = 0; i < bytes.length; i++) {
    const limbIndex: number = Math.floor(i / 2);
    if (limbIndex >= limbCount) break;
    const shift: number = (i % 2) * 8;
    out[limbIndex] += ((bytes[bytes.length - 1 - i] & 0xff) << shift);
  }
  return out;
}

/** 小端 16 位分段 → 大端字节（固定 byteLen） */
function limbsToBytes(limbs: number[], byteLen: number): Uint8Array {
  const out: Uint8Array = new Uint8Array(byteLen);
  for (let i = 0; i < byteLen; i++) {
    const limbIndex: number = Math.floor(i / 2);
    const limb: number = limbIndex < limbs.length ? limbs[limbIndex] : 0;
    const shift: number = (i % 2) * 8;
    out[byteLen - 1 - i] = (limb >> shift) & 0xff;
  }
  return out;
}

function compareLimbs(a: number[], b: number[], k: number): number {
  for (let i = k - 1; i >= 0; i--) {
    if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  }
  return 0;
}

/** a -= b（模 2^(16k)，a >= b 时即精确差） */
function subtractLimbs(a: number[], b: number[], k: number): void {
  let borrow: number = 0;
  for (let i = 0; i < k; i++) {
    let v: number = a[i] - b[i] - borrow;
    if (v < 0) {
      v += LIMB_BASE;
      borrow = 1;
    } else {
      borrow = 0;
    }
    a[i] = v;
  }
}

/** x = 2x mod n（x < n，n 最高位为 1） */
function doubleMod(x: number[], n: number[], k: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < k; i++) out.push(0);
  let carry: number = 0;
  for (let i = 0; i < k; i++) {
    const v: number = x[i] * 2 + carry;
    out[i] = v & 0xffff;
    carry = v >> 16;
  }
  if (carry > 0 || compareLimbs(out, n, k) >= 0) {
    subtractLimbs(out, n, k);
  }
  return out;
}

/** Montgomery 乘法上下文（R = 2^(16k)） */
class MontContext {
  k: number = 0;
  n: number[] = [];
  n0inv: number = 0;
  r2: number[] = [];
  r: number[] = [];

  constructor(modulus: number[]) {
    this.n = modulus;
    this.k = modulus.length;
    const k: number = this.k;
    let inv: number = 1;
    for (let i = 0; i < 4; i++) {
      inv = (inv * (2 - modulus[0] * inv)) & 0xffff;
    }
    this.n0inv = (LIMB_BASE - inv) & 0xffff;

    this.r = [];
    for (let i = 0; i < k; i++) this.r.push(0);
    this.r[0] = 1;

    this.r2 = [];
    for (let i = 0; i < k; i++) this.r2.push(0);
    this.r2[0] = 1;
    for (let i = 0; i < 32 * k; i++) {
      this.r2 = doubleMod(this.r2, modulus, k);
    }
  }

  /** montMul(a, b) = a * b * R^-1 mod n */
  montMul(a: number[], b: number[]): number[] {
    const k: number = this.k;
    const n: number[] = this.n;
    const t: number[] = [];
    for (let i = 0; i < 2 * k + 1; i++) t.push(0);

    for (let i = 0; i < k; i++) {
      const ai: number = a[i];
      if (ai === 0) continue;
      let carry: number = 0;
      for (let j = 0; j < k; j++) {
        const v: number = t[i + j] + ai * b[j] + carry;
        t[i + j] = v % LIMB_BASE;
        carry = Math.floor(v / LIMB_BASE);
      }
      let idx: number = i + k;
      while (carry > 0 && idx <= 2 * k) {
        const v: number = t[idx] + carry;
        t[idx] = v % LIMB_BASE;
        carry = Math.floor(v / LIMB_BASE);
        idx++;
      }
    }

    for (let i = 0; i < k; i++) {
      const m: number = (t[i] * this.n0inv) % LIMB_BASE;
      if (m === 0) continue;
      let carry: number = 0;
      for (let j = 0; j < k; j++) {
        const v: number = t[i + j] + m * n[j] + carry;
        t[i + j] = v % LIMB_BASE;
        carry = Math.floor(v / LIMB_BASE);
      }
      let idx: number = i + k;
      while (carry > 0 && idx <= 2 * k) {
        const v: number = t[idx] + carry;
        t[idx] = v % LIMB_BASE;
        carry = Math.floor(v / LIMB_BASE);
        idx++;
      }
    }

    const res: number[] = [];
    for (let i = 0; i < k; i++) res.push(t[k + i]);
    let needSub: boolean = t[2 * k] > 0;
    if (!needSub) needSub = compareLimbs(res, n, k) >= 0;
    if (needSub) subtractLimbs(res, n, k);
    return res;
  }
}

/** base^e mod n（Montgomery 域） */
function modPow(ctx: MontContext, base: number[], exponent: Uint8Array): number[] {
  const baseBar: number[] = ctx.montMul(base, ctx.r2);
  let acc: number[] = ctx.montMul(ctx.r, ctx.r2);
  for (let i = 0; i < exponent.length; i++) {
    const byte: number = exponent[i];
    for (let bit = 7; bit >= 0; bit--) {
      acc = ctx.montMul(acc, acc);
      if (((byte >> bit) & 1) === 1) {
        acc = ctx.montMul(acc, baseBar);
      }
    }
  }
  return ctx.montMul(acc, ctx.r);
}

// ------------------------------------------------------------------ 对外入口

/**
 * RSA PKCS#1 v1.5 加密单块明文，返回 base64。
 */
export function rsaEncryptBase64(pemBase64PublicKey: string, plaintext: string): string {
  const parts: RsaKeyParts = parseRsaPublicKey(pemBase64PublicKey);
  const modulusBytes: number = parts.modulus.length;
  if (modulusBytes <= 11) throw new Error('RSA 公钥长度异常');
  const k: number = Math.ceil(modulusBytes / 2);
  const encoder: util.TextEncoder = new util.TextEncoder();
  const data: Uint8Array = encoder.encodeInto(plaintext);
  if (data.length > modulusBytes - 11) throw new Error('RSA 明文过长，无法加密');

  // EM = 0x00 || 0x02 || PS(非零随机) || 0x00 || M
  const psLength: number = modulusBytes - data.length - 3;
  const em: Uint8Array = new Uint8Array(modulusBytes);
  em[0] = 0;
  em[1] = 2;
  for (let i = 0; i < psLength; i++) {
    em[2 + i] = Math.floor(Math.random() * 255) + 1;
  }
  em[2 + psLength] = 0;
  for (let i = 0; i < data.length; i++) {
    em[3 + psLength + i] = data[i];
  }

  const nLimbs: number[] = bytesToLimbs(parts.modulus, k);
  const ctx: MontContext = new MontContext(nLimbs);
  const emLimbs: number[] = bytesToLimbs(em, k);
  const encLimbs: number[] = modPow(ctx, emLimbs, parts.exponent);
  const encBytes: Uint8Array = limbsToBytes(encLimbs, modulusBytes);
  return bytesToBase64(encBytes);
}
