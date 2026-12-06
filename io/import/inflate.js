/** Synchronous zlib / deflate decoder (RFC 1950 / 1951). Pure, no dependencies; used for PDF streams so import stays a plain function. */

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

export class InflateError extends Error { constructor(m) { super(m); this.name = 'InflateError'; } }

/** Canonical Huffman table: counts per length and symbols sorted by code. */
function makeTable(lengths) {
  const count = new Uint16Array(16); const offs = new Uint16Array(16); const symbols = new Uint16Array(lengths.length);
  for (let i = 0; i < lengths.length; i++) count[lengths[i]]++;
  count[0] = 0;
  for (let i = 1; i < 16; i++) offs[i] = offs[i - 1] + count[i - 1];
  for (let i = 0; i < lengths.length; i++) if (lengths[i]) symbols[offs[lengths[i]]++] = i;
  return { count, symbols };
}
let FIXED = null;
const fixedTables = () => {
  if (FIXED) return FIXED;
  const l = new Uint8Array(288); for (let i = 0; i < 144; i++) l[i] = 8; for (let i = 144; i < 256; i++) l[i] = 9; for (let i = 256; i < 280; i++) l[i] = 7; for (let i = 280; i < 288; i++) l[i] = 8;
  FIXED = { lit: makeTable(l), dist: makeTable(new Uint8Array(30).fill(5)) };
  return FIXED;
};

/** Raw deflate data -> Uint8Array. `limit` caps the output size (decompression bombs). Truncated data returns what was decoded and sets `.truncated`. */
export function inflateRaw(src, limit = 512 * 1024 * 1024) {
  let pos = 0; let bitBuf = 0; let bitCnt = 0; let out = new Uint8Array(Math.max(1024, src.length * 4)); let o = 0; let truncated = false;
  const need = (n) => { if (o + n > out.length) { if (o + n > limit) throw new InflateError('The compressed data expands beyond the size limit.'); const b = new Uint8Array(Math.min(limit, Math.max(out.length * 2, o + n))); b.set(out.subarray(0, o)); out = b; } };
  const bits = (n) => {
    while (bitCnt < n) { if (pos >= src.length) throw new InflateError('eof'); bitBuf |= src[pos++] << bitCnt; bitCnt += 8; }
    const v = bitBuf & ((1 << n) - 1); bitBuf >>>= n; bitCnt -= n; return v;
  };
  const decode = (t) => {
    let code = 0; let first = 0; let index = 0;
    for (let len = 1; len < 16; len++) {
      code |= bits(1); const c = t.count[len];
      if (code - c < first) return t.symbols[index + (code - first)];
      index += c; first += c; first <<= 1; code <<= 1;
    }
    throw new InflateError('Invalid Huffman code.');
  };
  try {
    let last = 0;
    do {
      last = bits(1); const type = bits(2);
      if (type === 0) {
        bitBuf = 0; bitCnt = 0; if (pos + 4 > src.length) throw new InflateError('eof');
        const len = src[pos] | (src[pos + 1] << 8); pos += 4; if (pos + len > src.length) { const part = src.subarray(pos); need(part.length); out.set(part, o); o += part.length; throw new InflateError('eof'); }
        need(len); out.set(src.subarray(pos, pos + len), o); o += len; pos += len;
      } else if (type === 1 || type === 2) {
        let lit; let dist;
        if (type === 1) ({ lit, dist } = fixedTables());
        else {
          const hlit = bits(5) + 257; const hdist = bits(5) + 1; const hclen = bits(4) + 4; const cl = new Uint8Array(19);
          for (let i = 0; i < hclen; i++) cl[CL_ORDER[i]] = bits(3);
          const clt = makeTable(cl); const lens = new Uint8Array(hlit + hdist); let i = 0;
          while (i < hlit + hdist) {
            const s = decode(clt);
            if (s < 16) lens[i++] = s;
            else {
              let rep; let val = 0;
              if (s === 16) { if (i === 0) throw new InflateError('Invalid code lengths.'); val = lens[i - 1]; rep = 3 + bits(2); } else if (s === 17) rep = 3 + bits(3); else rep = 11 + bits(7);
              if (i + rep > hlit + hdist) throw new InflateError('Invalid code lengths.');
              while (rep--) lens[i++] = val;
            }
          }
          lit = makeTable(lens.subarray(0, hlit)); dist = makeTable(lens.subarray(hlit));
        }
        for (;;) {
          const s = decode(lit);
          if (s < 256) { need(1); out[o++] = s; }
          else if (s === 256) break;
          else {
            const si = s - 257; if (si >= 29) throw new InflateError('Invalid length code.');
            const len = LEN_BASE[si] + bits(LEN_EXTRA[si]); const ds = decode(dist); if (ds >= 30) throw new InflateError('Invalid distance code.');
            const d = DIST_BASE[ds] + bits(DIST_EXTRA[ds]); if (d > o) throw new InflateError('Invalid distance.');
            need(len); for (let k = 0; k < len; k++) { out[o] = out[o - d]; o++; }
          }
        }
      } else throw new InflateError('Invalid block type.');
    } while (!last);
  } catch (e) {
    if (e instanceof InflateError && e.message === 'eof') truncated = true; else throw e;
  }
  const res = out.slice(0, o); res.truncated = truncated; return res;
}

/** zlib wrapper (2 byte header, Adler-32 ignored). Some producers omit the header; fall back to raw deflate. */
export function inflate(src, limit) {
  if (src.length >= 2 && (src[0] & 0x0f) === 8 && ((src[0] << 8) | src[1]) % 31 === 0) return inflateRaw(src.subarray(2 + (src[1] & 0x20 ? 4 : 0)), limit);
  return inflateRaw(src, limit);
}
