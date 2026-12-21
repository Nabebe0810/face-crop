// JPEG のヘッダ解析と、jpegtran（WASM）による無劣化の切り抜き。
// 画素を復号・再圧縮しないので、画質は元のまま。EXIF・ICC などのメタデータもそのまま残す。

export function isJpeg(bytes) {
  return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

// SOF からサイズとサンプリング係数、APP1(EXIF) から向きを読む。
export function parseJpeg(bytes) {
  const info = { width: 0, height: 0, mcuW: 8, mcuH: 8, orientation: 1 };
  let p = 2;
  while (p + 4 <= bytes.length) {
    if (bytes[p] !== 0xff) { p++; continue; }
    const marker = bytes[p + 1];
    if (marker === 0xff) { p++; continue; }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { p += 2; continue; }
    if (marker === 0xd9 || marker === 0xda) break;
    const len = (bytes[p + 2] << 8) | bytes[p + 3];
    const seg = p + 4;
    if (marker === 0xe1 && bytes[seg] === 0x45 && bytes[seg + 1] === 0x78 && bytes[seg + 2] === 0x69 && bytes[seg + 3] === 0x66) {
      const o = readExifOrientation(bytes, seg + 6, len - 8);
      if (o) info.orientation = o;
    }
    // SOF0-15（DHT=C4, JPG=C8, DAC=CC を除く）
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      info.height = (bytes[seg + 1] << 8) | bytes[seg + 2];
      info.width = (bytes[seg + 3] << 8) | bytes[seg + 4];
      const nc = bytes[seg + 5];
      let hmax = 1, vmax = 1;
      for (let i = 0; i < nc; i++) {
        const s = bytes[seg + 6 + i * 3 + 1];
        hmax = Math.max(hmax, s >> 4);
        vmax = Math.max(vmax, s & 15);
      }
      // 1 成分（グレー）は 8x8
      info.mcuW = nc === 1 ? 8 : 8 * hmax;
      info.mcuH = nc === 1 ? 8 : 8 * vmax;
    }
    p += 2 + len;
  }
  return info;
}

function readExifOrientation(b, tiff, len) {
  if (tiff + 8 > b.length) return 0;
  const le = b[tiff] === 0x49;
  const u16 = (o) => le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1];
  const u32 = (o) => le ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0
                        : ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  const ifd = tiff + u32(tiff + 4);
  if (ifd + 2 > b.length) return 0;
  const n = u16(ifd);
  for (let i = 0; i < n; i++) {
    const e = ifd + 2 + i * 12;
    if (e + 12 > b.length) break;
    if (u16(e) === 0x0112) {
      const v = u16(e + 8);
      return v >= 1 && v <= 8 ? v : 0;
    }
  }
  return 0;
}

// 表示上の座標（向きを補正した後）→ 生データの座標。W,H は生データのサイズ。
export function displayToRaw(o, x, y, W, H) {
  switch (o) {
    case 2: return [W - x, y];
    case 3: return [W - x, H - y];
    case 4: return [x, H - y];
    case 5: return [y, x];
    case 6: return [y, H - x];
    case 7: return [W - y, H - x];
    case 8: return [W - y, x];
    default: return [x, y];
  }
}

export function rawToDisplay(o, u, v, W, H) {
  switch (o) {
    case 2: return [W - u, v];
    case 3: return [W - u, H - v];
    case 4: return [u, H - v];
    case 5: return [v, u];
    case 6: return [H - v, u];
    case 7: return [H - v, W - u];
    case 8: return [v, W - u];
    default: return [u, v];
  }
}

function mapRect(fn, o, r, W, H) {
  const [a, b] = fn(o, r.x, r.y, W, H);
  const [c, d] = fn(o, r.x + r.w, r.y + r.h, W, H);
  const x = Math.min(a, c), y = Math.min(b, d);
  return { x, y, w: Math.abs(c - a), h: Math.abs(d - b) };
}

// 表示上の矩形を、jpegtran が無劣化で切れる生データの矩形に直す。
// 左上は MCU の格子に揃う必要がある。広げる（外側に丸める）のが基本だが、
// 表示上の「下」（衣装の側）に広がる向きの辺だけは内側に丸める。
export function planLosslessCrop(info, disp) {
  const { width: W, height: H, mcuW, mcuH, orientation: o } = info;
  const raw = mapRect(displayToRaw, o, disp, W, H);
  let u0 = Math.max(0, Math.round(raw.x)), v0 = Math.max(0, Math.round(raw.y));
  const u1 = Math.min(W, Math.round(raw.x + raw.w)), v1 = Math.min(H, Math.round(raw.y + raw.h));
  const pick = (val, step, axis) => {
    const out = Math.floor(val / step) * step;
    const inn = Math.min(Math.ceil(val / step) * step, axis === 'u' ? u1 - 1 : v1 - 1);
    if (out === val) return out;
    const test = axis === 'u' ? { x: out, y: v0, w: u1 - out, h: v1 - v0 } : { x: u0, y: out, w: u1 - u0, h: v1 - out };
    const d = mapRect(rawToDisplay, o, test, W, H);
    const bottomGrew = d.y + d.h > disp.y + disp.h + 0.5;
    return bottomGrew && inn > out ? Math.floor(inn / step) * step : out;
  };
  u0 = pick(u0, mcuW, 'u');
  v0 = pick(v0, mcuH, 'v');
  const rawRect = { x: u0, y: v0, w: Math.max(1, u1 - u0), h: Math.max(1, v1 - v0) };
  const dispRect = mapRect(rawToDisplay, o, rawRect, W, H);
  return { raw: rawRect, display: dispRect };
}

let modPromise = null;
async function jpegtranModule() {
  if (!modPromise) {
    modPromise = (async () => {
      if (!self.createJpegtran) {
        await new Promise((res, rej) => {
          const s = document.createElement('script');
          s.src = new URL('../vendor/jpegtran.js', import.meta.url).href;
          s.onload = res; s.onerror = () => rej(new Error('jpegtran の読み込みに失敗'));
          document.head.appendChild(s);
        });
      }
      return true;
    })();
  }
  await modPromise;
  // 呼び出しごとに新しいインスタンスを作る（main の静的な状態を持ち越さないため）
  let err = '';
  const m = await self.createJpegtran({ print: () => {}, printErr: (e) => { err += e + '\n'; } });
  return { m, getErr: () => err };
}

// 生データの矩形で無劣化の切り抜きを行い、JPEG のバイト列を返す。
export async function losslessCrop(bytes, rawRect) {
  const { m, getErr } = await jpegtranModule();
  m.FS.writeFile('/in.jpg', bytes);
  const spec = `${rawRect.w}x${rawRect.h}+${rawRect.x}+${rawRect.y}`;
  let rc;
  try {
    rc = m.callMain(['-copy', 'all', '-crop', spec, '-outfile', '/out.jpg', '/in.jpg']);
  } catch (e) {
    throw new Error('jpegtran が失敗しました: ' + (e.message || e) + ' ' + getErr());
  }
  if (rc) throw new Error('jpegtran が失敗しました（' + rc + '）: ' + getErr());
  return m.FS.readFile('/out.jpg');
}
