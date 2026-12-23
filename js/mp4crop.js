// MP4 / MOV の下側を、映像を再圧縮せずに切る。
// H.264 / HEVC の設定（SPS）が持つ「表示範囲」と、MP4 側の寸法だけを書き換える。
// 映像のデータは 1 ビットも変えないので画質は落ちない。その代わり、切った部分のデータはファイルに残る（表示されないだけ）。
// 音を消すときは、音声トラックを外したうえで、音のデータも 0 で塗りつぶす（こちらは元に戻せない）。

const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'mvex', 'moof', 'traf']);
const AVC = new Set(['avc1', 'avc3']);
const HEVC = new Set(['hvc1', 'hev1', 'dvh1', 'dvhe']);

const view = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const u32 = (b, o) => view(b).getUint32(o);
const u64 = (b, o) => Number(view(b).getBigUint64(o));
const typeAt = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
const concat = (list) => {
  const out = new Uint8Array(list.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of list) { out.set(x, o); o += x.length; }
  return out;
};
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const read = async (blob, from, to) => new Uint8Array(await blob.slice(from, to).arrayBuffer());

// ---------- 箱（box）の読み書き ----------
function parseBoxes(b, from = 0) {
  const out = [];
  let o = from;
  while (o + 8 <= b.length) {
    let size = u32(b, o), head = 8;
    if (size === 1) { size = u64(b, o + 8); head = 16; }
    if (size === 0) size = b.length - o;
    if (size < head || o + size > b.length) throw new Error('MP4 の構造を読めませんでした。');
    const type = typeAt(b, o + 4), body = b.slice(o + head, o + size);
    out.push(CONTAINERS.has(type) ? { type, kids: parseBoxes(body) } : { type, body });
    o += size;
  }
  if (o < b.length) out.push({ raw: b.slice(o) }); // QuickTime の終端の 4 バイトなど
  return out;
}
function writeBox(x) {
  if (x.raw) return x.raw;
  const body = x.kids ? concat(x.kids.map(writeBox)) : x.body;
  const h = new Uint8Array(8);
  view(h).setUint32(0, body.length + 8);
  for (let i = 0; i < 4; i++) h[4 + i] = x.type.charCodeAt(i);
  return concat([h, body]);
}
const isTrack = (t, kind) => t.type === 'trak' && typeAt(kid(t, 'mdia', 'hdlr').body, 8) === kind;
const trackId = (t) => { const b = kid(t, 'tkhd').body; return u32(b, b[0] === 1 ? 20 : 12); };
const kid = (x, ...path) => path.reduce((p, t) => p?.kids?.find((k) => k.type === t), x);

async function topLevel(file) {
  const out = [];
  let o = 0;
  while (o + 8 <= file.size) {
    const h = await read(file, o, Math.min(o + 16, file.size));
    let size = u32(h, 0), head = 8;
    if (size === 1) { size = u64(h, 8); head = 16; }
    if (size === 0) size = file.size - o;
    const type = typeAt(h, 4);
    if (size < head || o + size > file.size) throw new Error('MP4 の構造を読めませんでした（途中で切れたファイルの可能性）。');
    out.push({ type, start: o, end: o + size, head });
    o += size;
  }
  return out;
}

// ---------- SPS（映像の設定）の書き換え ----------
class Bits {
  constructor(nal) { // エミュレーション防止の 03 を外してビット列にする
    let s = '', zeros = 0;
    for (const x of nal) {
      if (zeros >= 2 && x === 3) { zeros = 0; continue; }
      zeros = x === 0 ? zeros + 1 : 0;
      s += x.toString(2).padStart(8, '0');
    }
    this.s = s; this.p = 0;
  }
  u(n) {
    if (this.p + n > this.s.length) throw new Error('映像の設定を読めませんでした。');
    const v = parseInt(this.s.slice(this.p, this.p + n) || '0', 2); this.p += n; return v;
  }
  ue() { let z = 0; while (this.u(1) === 0) z++; return z ? 2 ** z - 1 + this.u(z) : 0; }
  se() { const k = this.ue(); return k & 1 ? (k + 1) / 2 : -k / 2; }
}
const ueBits = (v) => { const b = (v + 1).toString(2); return '0'.repeat(b.length - 1) + b; };
function toNal(bits) {
  const s = bits.slice(0, bits.lastIndexOf('1') + 1); // 終端の 1 まで。後ろは 0 で詰め直す
  const out = [];
  let zeros = 0;
  for (let i = 0; i < s.length; i += 8) {
    const x = parseInt(s.slice(i, i + 8).padEnd(8, '0'), 2);
    if (zeros >= 2 && x <= 3) { out.push(3); zeros = 0; }
    out.push(x);
    zeros = x === 0 ? zeros + 1 : 0;
  }
  return Uint8Array.from(out);
}

// 表示範囲の位置まで読み進める
function readSps(nal, hevc) {
  const r = new Bits(nal);
  let chroma = 1, separate = 0, w, h, frameOnly = 1;
  if (hevc) {
    r.u(16); r.u(4);
    const sub = r.u(3); r.u(1);
    r.p += 96;
    const flags = [];
    for (let i = 0; i < sub; i++) flags.push([r.u(1), r.u(1)]);
    if (sub > 0) r.p += 2 * (8 - sub);
    for (const [p, l] of flags) r.p += (p ? 88 : 0) + (l ? 8 : 0);
    r.ue();
    chroma = r.ue();
    if (chroma === 3) separate = r.u(1);
    w = r.ue(); h = r.ue();
  } else {
    r.u(8);
    const profile = r.u(8); r.u(16); r.ue();
    if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(profile)) {
      chroma = r.ue();
      if (chroma === 3) separate = r.u(1);
      r.ue(); r.ue(); r.u(1);
      if (r.u(1)) {
        for (let i = 0; i < (chroma !== 3 ? 8 : 12); i++) {
          if (!r.u(1)) continue;
          let last = 8, next = 8;
          for (let j = 0; j < (i < 6 ? 16 : 64); j++) {
            if (next) next = (last + r.se() + 256) % 256;
            if (next) last = next;
          }
        }
      }
    }
    r.ue();
    const poc = r.ue();
    if (poc === 0) r.ue();
    else if (poc === 1) { r.u(1); r.se(); r.se(); const n = r.ue(); for (let i = 0; i < n; i++) r.se(); }
    r.ue(); r.u(1);
    w = (r.ue() + 1) * 16;
    const units = r.ue() + 1;
    frameOnly = r.u(1);
    h = units * 16 * (2 - frameOnly);
    if (!frameOnly) r.u(1);
    r.u(1);
  }
  const at = r.p;
  const crop = r.u(1) ? [r.ue(), r.ue(), r.ue(), r.ue()] : [0, 0, 0, 0]; // 左・右・上・下
  const sub = separate ? 0 : chroma;
  const ux = sub === 1 || sub === 2 ? 2 : 1, uy = (sub === 1 ? 2 : 1) * (2 - frameOnly);
  return { bits: r.s, at, rest: r.p, crop, ux, uy,
    width: w - (crop[0] + crop[1]) * ux, height: h - (crop[2] + crop[3]) * uy };
}
// H.264 で色の規格が書かれていないと、再生側が高さから推測する（Chrome は 720 以上で BT.709、未満で BT.601）。
// 切って 720 を下回ると色味が変わるので、元の大きさでの推測を明記するための値を返す。書かれていれば null。
function missingColor(s) {
  const r = new Bits(new Uint8Array(0));
  r.s = s.bits; r.p = s.rest;
  let full = 0;
  if (r.u(1)) {
    if (r.u(1) && r.u(8) === 255) r.u(32);
    if (r.u(1)) r.u(1);
    if (r.u(1)) {
      r.u(3); full = r.u(1);
      if (r.u(1)) { r.u(16); if (r.u(8) !== 2) return null; }
    }
  }
  return { code: s.height >= 720 ? 1 : 6, full };
}
function cropSps(nal, hevc, side, px) {
  const s = readSps(nal, hevc), crop = [...s.crop];
  crop[side] += px / (side === 1 ? s.ux : s.uy);
  return toNal(s.bits.slice(0, s.at) + '1' + crop.map(ueBits).join('') + s.bits.slice(s.rest));
}

// avcC / hvcC の中の SPS を取り出し、fn で置き換えた設定を返す
function mapConfig(body, hevc, fn) {
  const out = [];
  let o;
  const nal = (isSps) => {
    const n = view(body).getUint16(o), x = body.slice(o + 2, o + 2 + n);
    o += 2 + n;
    const y = isSps ? fn(x) : x;
    out.push(Uint8Array.of(y.length >> 8, y.length & 255), y);
  };
  if (hevc) {
    out.push(body.slice(0, 23)); o = 23;
    for (let i = 0; i < body[22]; i++) {
      const t = body[o] & 63, n = view(body).getUint16(o + 1);
      out.push(body.slice(o, o + 3)); o += 3;
      for (let j = 0; j < n; j++) nal(t === 33);
    }
  } else {
    out.push(body.slice(0, 6)); o = 6;
    for (let i = 0; i < (body[5] & 31); i++) nal(true);
  }
  out.push(body.slice(o));
  return concat(out);
}

// ---------- 映像トラックの情報 ----------
export async function openMp4(file) {
  const top = await topLevel(file);
  const m = top.find((x) => x.type === 'moov');
  if (!m) throw new Error('MP4 の動画ではないか、壊れています。');
  const moov = { type: 'moov', kids: parseBoxes(await read(file, m.start + m.head, m.end)) };
  const trak = moov.kids.find((t) => isTrack(t, 'vide'));
  if (!trak) throw new Error('映像が入っていません。');

  const stsd = kid(trak, 'mdia', 'minf', 'stbl', 'stsd');
  const entries = parseBoxes(stsd.body, 8);
  const spsList = [];
  let hevc = false, lengthSize = 4, info = null;
  for (const e of entries) {
    if (!AVC.has(e.type) && !HEVC.has(e.type)) {
      throw new Error(`この動画の形式（${e.type}）には対応していません。H.264 か HEVC（H.265）の動画を使ってください。`);
    }
    hevc = HEVC.has(e.type);
    e.fixed = e.body.slice(0, 78);
    e.kids = parseBoxes(e.body, 78);
    if (e.kids.some((k) => k.type === 'lhvC')) throw new Error('空間ビデオ（立体の動画）には対応していません。');
    const conf = e.kids.find((k) => k.type === (hevc ? 'hvcC' : 'avcC'));
    if (!conf) throw new Error('映像の設定を読めませんでした。');
    lengthSize = (conf.body[hevc ? 21 : 4] & 3) + 1;
    mapConfig(conf.body, hevc, (x) => {
      const s = readSps(x, hevc);
      if (info && (info.width !== s.width || info.height !== s.height)) throw new Error('途中で大きさが変わる動画には対応していません。');
      info = s; spsList.push(x);
      return x;
    });
  }
  if (!info) throw new Error('映像の設定がファイルの先頭に無い動画には対応していません。');

  // 回転（スマホの縦動画は横向きの映像 + 回転の指定）
  const tkhd = kid(trak, 'tkhd').body, off = tkhd[0] === 1 ? 52 : 40; // 行列の位置
  const mat = [0, 4, 12, 16].map((k) => Math.sign(view(tkhd).getInt32(off + k))).join();
  // 画面の下が、映像の下（回転なし）か右（スマホの縦撮り）のときだけ扱う。
  // 180°・270° は映像の上か左を切ることになり、その指定を Chrome が無視して残す側を取り違える（2026-12-22 に確認）。
  const side = { '1,0,0,1': 3, '0,1,-1,0': 1 }[mat];
  if (!side) throw new Error('上下逆さまや左右反転で記録された動画には対応していません（画質を落とさずに切ると、再生ソフトによって残る側が変わるため）。');
  const vertical = side === 3;
  const ftyp = top.find((x) => x.type === 'ftyp');
  const quicktime = !ftyp || typeAt(await read(file, ftyp.start + ftyp.head, ftyp.start + ftyp.head + 4), 0) === 'qt  ';
  return { quicktime, file, top, moovAt: m, moov, trak, sound: moov.kids.filter((t) => isTrack(t, 'soun')), stsd, entries, spsList, hevc, lengthSize, off, side,
    width: vertical ? info.width : info.height, height: vertical ? info.height : info.width, // 画面で見た向き
    color: hevc ? null : missingColor(info), step: vertical ? info.uy : info.ux };
}

// 切る量を、切れる単位（ふつう 2px）に揃える。other は反対側から切る量
export function snapCut(info, px, other = 0) {
  const max = info.height - 32 - other;
  return Math.max(0, Math.floor(Math.min(Math.round(px / info.step) * info.step, max) / info.step) * info.step);
}

// ---------- 映像の途中に SPS が繰り返し入っている場合 ----------
// そのままだと再生中に元の大きさへ戻るので、同じ長さの「詰め物」に置き換える（位置がずれない）。
async function* samples(info) {
  const stbl = kid(info.trak, 'mdia', 'minf', 'stbl');
  const get = (t) => kid(stbl, t)?.body;
  const sz = get('stsz'), sc = get('stsc'), co = get('stco') || get('co64'), big = !get('stco');
  if (!sz) throw new Error('この MP4 の構造には対応していません。');
  if (sc && co) {
    const fixed = u32(sz, 4), total = u32(sz, 8), runs = u32(sc, 4), chunks = u32(co, 4);
    let i = 0, r = 0;
    for (let c = 0; c < chunks && i < total; c++) {
      while (r + 1 < runs && u32(sc, 8 + (r + 1) * 12) <= c + 1) r++;
      let p = big ? u64(co, 8 + c * 8) : u32(co, 8 + c * 4);
      for (let k = u32(sc, 8 + r * 12 + 4); k > 0 && i < total; k--, i++) {
        const n = fixed || u32(sz, 12 + i * 4);
        yield [p, n]; p += n;
      }
    }
  }
  yield* fragments(info, trackId(info.trak));
}
// 分割された MP4（画面録画やブラウザの録画）
async function* fragments(info, id) {
  const trex = kid(info.moov, 'mvex')?.kids.find((k) => k.type === 'trex' && u32(k.body, 4) === id)?.body;
  for (const m of info.top.filter((x) => x.type === 'moof')) {
    let prevEnd = m.start;
    for (const t of parseBoxes(await read(info.file, m.start + m.head, m.end)).filter((x) => x.type === 'traf')) {
      const h = kid(t, 'tfhd').body, f = u32(h, 0) & 0xffffff;
      let o = 8, base = f & 0x20000 ? m.start : prevEnd;
      if (f & 1) { base = u64(h, o); o += 8; }
      if (f & 2) o += 4;
      if (f & 8) o += 4;
      const size = f & 16 ? u32(h, o) : trex ? u32(trex, 16) : 0;
      let p = base;
      for (const { body: b } of t.kids.filter((x) => x.type === 'trun')) {
        const g = u32(b, 0) & 0xffffff, n = u32(b, 4);
        let q = 8;
        if (g & 1) { p = base + view(b).getInt32(q); q += 4; }
        if (g & 4) q += 4;
        for (let i = 0; i < n; i++) {
          if (g & 0x100) q += 4;
          let s = size;
          if (g & 0x200) { s = u32(b, q); q += 4; }
          if (g & 0x400) q += 4;
          if (g & 0x800) q += 4;
          if (u32(h, 4) === id) yield [p, s];
          p += s;
        }
      }
      prevEnd = p;
    }
  }
}

async function findInlineSps(info, onProgress) {
  const { file, hevc, lengthSize: L } = info, patches = [], WIN = 1 << 20;
  let buf = new Uint8Array(0), at = 0;
  const need = async (p, n) => {
    if (p < at || p + n > at + buf.length) {
      at = p; buf = await read(file, p, Math.min(file.size, p + Math.max(WIN, n)));
      if (n > buf.length) throw new Error('映像のデータが途中で切れています。');
      onProgress?.(p / file.size);
    }
    return p - at;
  };
  for await (const [start, size] of samples(info)) {
    let p = start;
    const end = start + size;
    while (p + L < end) {
      let o = await need(p, L + 1), n = 0;
      for (let i = 0; i < L; i++) n = n * 256 + buf[o + i];
      if (p + L + n > end) throw new Error('映像のデータを読めませんでした。');
      const t = hevc ? (buf[o + L] >> 1) & 63 : buf[o + L] & 31;
      if (n && t === (hevc ? 33 : 7)) {
        o = await need(p + L, n);
        const nal = buf.slice(o, o + n);
        if (!info.spsList.some((s) => same(s, nal))) throw new Error('途中で映像の設定が変わる動画には対応していません。');
        const fill = new Uint8Array(n).fill(255);
        if (hevc) { fill[0] = 38 << 1; fill[1] = nal[1]; } else fill[0] = 12;
        fill[n - 1] = 0x80;
        patches.push({ start: p + L, end: p + L + n, bytes: fill });
      }
      p += L + n;
    }
  }
  return patches;
}

// ---------- 音のデータの塗りつぶし ----------
const ZERO = new Uint8Array(1 << 20);
async function silence(info) {
  const patches = [];
  const wipe = (from, to) => {
    for (let p = from; p < to; p += ZERO.length) {
      const end = Math.min(to, p + ZERO.length);
      patches.push({ start: p, end, bytes: ZERO.subarray(0, end - p) });
    }
  };
  // 音のかたまりは、次のかたまり（どのトラックでも）か mdat の終わりまで。無圧縮の音は 1 件の大きさの書き方が
  // まちまちなので、大きさの表は使わない
  const chunks = (t) => kid(t, 'mdia', 'minf', 'stbl').kids.filter((c) => c.type === 'stco' || c.type === 'co64')
    .flatMap(({ type, body }) => Array.from({ length: u32(body, 4) }, (_, i) => (type === 'co64' ? u64(body, 8 + i * 8) : u32(body, 8 + i * 4))));
  const keep = new Set(info.moov.kids.filter((t) => t.type === 'trak' && !info.sound.includes(t)).flatMap(chunks));
  const mine = new Set(info.sound.flatMap(chunks));
  const all = [...new Set([...keep, ...mine])].sort((a, b) => a - b);
  const mdat = info.top.filter((x) => x.type === 'mdat');
  all.forEach((p, i) => {
    const box = !keep.has(p) && mdat.find((x) => p >= x.start + x.head && p < x.end);
    if (box) wipe(p, Math.min(box.end, all[i + 1] ?? box.end));
  });
  for (const t of info.sound) for await (const [p, n] of fragments(info, trackId(t))) wipe(p, p + n);
  return patches;
}

// ---------- 書き出し ----------
function cropTrack(info, trak, cut) {
  const { side, hevc } = info;
  const entries = info.entries.map((e) => {
    const fixed = e.fixed.slice(), at = side === 1 ? 24 : 26;
    view(fixed).setUint16(at, view(fixed).getUint16(at) - cut);
    const kids = e.kids.filter((k) => k.type !== 'clap') // 古い表示範囲の指定が残ると食い違う
      .map((k) => (k.type === (hevc ? 'hvcC' : 'avcC')
        ? { type: k.type, body: mapConfig(k.body, hevc, (x) => cropSps(x, hevc, side, cut)) } : k));
    if (info.color && !kids.some((k) => k.type === 'colr')) {
      const { code, full } = info.color, qt = info.quicktime;
      kids.push({ type: 'colr', body: Uint8Array.of(...new TextEncoder().encode(qt ? 'nclc' : 'nclx'), 0, code, 0, code, 0, code, ...(qt ? [] : [full << 7])) });
    }
    return writeBox({ type: e.type, body: concat([fixed, ...kids.map(writeBox)]) });
  });
  kid(trak, 'mdia', 'minf', 'stbl', 'stsd').body = concat([info.stsd.body.slice(0, 8), ...entries]);
  trak.kids = trak.kids.filter((k) => k.type !== 'tapt');

  const tk = kid(trak, 'tkhd').body, v = view(tk), sizeAt = info.off + (side === 1 ? 36 : 40);
  v.setUint32(sizeAt, Math.round(v.getUint32(sizeAt) * (info.height - cut) / info.height));
}
function dropTracks(moov, gone) {
  moov.kids = moov.kids.filter((k) => k.type !== 'trak' || !gone.has(trackId(k)));
  const mvex = kid(moov, 'mvex');
  if (mvex) mvex.kids = mvex.kids.filter((k) => k.type !== 'trex' || !gone.has(u32(k.body, 4)));
  // 音のほうが長い動画では、全体の長さを残ったトラックに合わせる
  const time = (b, o32, o64) => (b[0] === 1 ? u64(b, o64) : u32(b, o32));
  const len = Math.max(...moov.kids.filter((k) => k.type === 'trak').map((t) => time(kid(t, 'tkhd').body, 20, 28)));
  const mv = kid(moov, 'mvhd').body;
  if (len > 0 && len < time(mv, 16, 24)) {
    if (mv[0] === 1) view(mv).setBigUint64(24, BigInt(len)); else view(mv).setUint32(16, len);
  }
}

// 元のファイルの断片と差し替え分をつないだ Blob を返す（大きな動画でもメモリに載せない）
export async function rewrite(info, { cut = 0, mute = false }, onProgress) {
  const { file, moovAt } = info;
  cut = snapCut(info, cut);
  mute &&= info.sound.length > 0;
  if (!cut && !mute) throw new Error('変える所がありません。バーを上へ動かすか、「音を消して保存」を選んでください。');
  const patches = cut ? await findInlineSps(info, (p) => onProgress?.(p / 2)) : [];
  const gone = new Set(mute ? info.sound.map(trackId) : []); // 外すトラックの番号
  if (mute) for (const p of await silence(info)) patches.push(p);

  // moov を複製して書き換える（同じ動画で何度でもやり直せるように元は触らない）
  const moov = structuredClone(info.moov);
  const trak = moov.kids[info.moov.kids.indexOf(info.trak)];
  if (cut) cropTrack(info, trak, cut);
  if (mute) dropTracks(moov, gone);

  // moov が前にあると後ろの映像の位置がずれるので、位置の表を直す
  const delta = writeBox(moov).length - (moovAt.end - moovAt.start);
  if (delta || mute) {
    for (const t of moov.kids.filter((x) => x.type === 'trak')) {
      for (const c of kid(t, 'mdia', 'minf', 'stbl').kids) {
        if (c.type !== 'stco' && c.type !== 'co64') continue;
        const d = view(c.body), n = d.getUint32(4), w = c.type === 'stco' ? 4 : 8;
        for (let i = 0; i < n; i++) {
          const o = 8 + i * w, p = w === 4 ? d.getUint32(o) : u64(c.body, o);
          if (p < moovAt.end) continue;
          if (w === 8) d.setBigUint64(o, BigInt(p + delta));
          else if (p + delta < 2 ** 32) d.setUint32(o, p + delta);
          else throw new Error('ファイルが大きすぎて書き換えられません。');
        }
      }
    }
    for (const m of info.top.filter((x) => ['moof', 'mfra', 'sidx'].includes(x.type) && x.start >= moovAt.end)) {
      if (m.type === 'sidx' && !gone.has(u32(await read(file, m.start + m.head, m.start + m.head + 8), 4))) continue;
      if (m.type !== 'moof') { // 頭出し用の索引。無くても再生できるので無効にする
        patches.push({ start: m.start + 4, end: m.start + 8, bytes: new TextEncoder().encode('free') });
        continue;
      }
      const box = { type: 'moof', kids: parseBoxes(await read(file, m.start + m.head, m.end)) };
      let hit = false, dropped = false;
      for (const t of box.kids.filter((x) => x.type === 'traf')) {
        const h = kid(t, 'tfhd').body;
        if (gone.has(u32(h, 4))) { t.type = 'free'; hit = dropped = true; continue; } // 長さは変えない（位置がずれない）
        if (dropped && !(u32(h, 0) & 0x20001)) throw new Error('この MP4 の構造では音を消せません。'); // 位置が前の音声を基準にしている
        if (u32(h, 0) & 1) { view(h).setBigUint64(8, BigInt(u64(h, 8) + delta)); hit = true; }
      }
      if (hit) patches.push({ start: m.start + m.head, end: m.end, bytes: concat(box.kids.map(writeBox)) });
    }
  }
  patches.push({ start: moovAt.start, end: moovAt.end, bytes: writeBox(moov) });
  patches.sort((a, b) => a.start - b.start);

  const parts = [];
  let o = 0;
  // 音の差し替えは 1 時間で 10 万か所を超える。Blob の部品が多すぎるとブラウザが固まるので、近い物は 8MB ごとにまとめる
  for (let i = 0, j; i < patches.length; i = j) {
    const from = patches[i].start, near = [];
    let q = from;
    for (j = i; j < patches.length && (j === i || patches[j].end - from <= 8 << 20); j++) {
      if (patches[j].start < q || from < o) throw new Error('MP4 の構造を読めませんでした。');
      q = patches[j].end;
    }
    const buf = j - i > 8 ? await read(file, from, q) : null;
    let c = from;
    for (const p of patches.slice(i, j)) {
      near.push(buf ? buf.subarray(c - from, p.start - from) : file.slice(c, p.start), p.bytes);
      c = p.end;
    }
    parts.push(file.slice(o, from), ...(buf ? [new Blob([concat(near)])] : near));
    o = q;
    onProgress?.(0.5 + o / file.size / 2);
  }
  parts.push(file.slice(o));
  return { blob: new Blob(parts, { type: file.type || 'video/mp4' }), width: info.width, height: info.height - cut, cut, mute };
}
