// A fast PNG writer: straight RGBA pixels, with a zero-overhead path when k = 1
// for native Retina rendering.
import { deflateSync } from "zlib";

const TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  TABLE[n] = c >>> 0;
}

/** `px` holds 0xAABBGGRR, `w` x `h`; each becomes `k` x `k` in the file. */
export function png(px, w, h, k = 1) {
  const outW = w * k;
  const outH = h * k;
  const rowBytes = outW * 4;
  const stride = rowBytes + 1;
  const raw = new Uint8Array(stride * outH);
  if (k === 1) {
    const src = new Uint8Array(px.buffer, px.byteOffset, w * h * 4);
    for (let y = 0; y < h; y++) {
      raw.set(src.subarray(y * rowBytes, (y + 1) * rowBytes), y * stride + 1);
    }
  } else {
    const row = new Uint32Array(outW);
    const bytes = new Uint8Array(row.buffer);
    for (let y = 0; y < h; y++) {
      for (let x = 0, o = 0; x < w; x++) for (let i = 0; i < k; i++) row[o++] = px[y * w + x];
      for (let j = 0; j < k; j++) raw.set(bytes, (y * k + j) * stride + 1);
    }
  }
  const body = deflateSync(raw, { level: 1 });
  const out = new Uint8Array(57 + body.length);
  const view = new DataView(out.buffer);
  out.set([137, 80, 78, 71, 13, 10, 26, 10]);
  let p = 8;
  const chunk = (type, data) => {
    view.setUint32(p, data.length);
    for (let i = 0; i < 4; i++) out[p + 4 + i] = type.charCodeAt(i);
    out.set(data, p + 8);
    let c = 0xffffffff;
    for (let i = p + 4; i < p + 8 + data.length; i++) c = TABLE[(c ^ out[i]) & 255] ^ (c >>> 8);
    view.setUint32(p + 8 + data.length, (c ^ 0xffffffff) >>> 0);
    p += 12 + data.length;
  };
  const head = new Uint8Array(13);
  const hv = new DataView(head.buffer);
  hv.setUint32(0, outW);
  hv.setUint32(4, outH);
  head[8] = 8;
  head[9] = 6;
  chunk("IHDR", head);
  chunk("IDAT", body);
  chunk("IEND", new Uint8Array(0));
  return out;
}
