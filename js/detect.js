// 顔の検出（Face Landmarker）と、髪・肌・衣装の画素分類（Selfie Multiclass）から、
// 「顔と髪を欠かさず、衣装を入れない」切り抜き範囲を決める。すべてブラウザの中で動く。
import { FilesetResolver, FaceLandmarker, ImageSegmenter } from '../vendor/mediapipe/vision_bundle.mjs';

const base = new URL('../vendor/', import.meta.url).href;
let ready = null;
let landmarker, segmenter;

export function initModels() {
  if (!ready) {
    ready = (async () => {
      const fileset = await FilesetResolver.forVisionTasks(base + 'mediapipe/wasm');
      landmarker = await FaceLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: base + 'models/face_landmarker.task', delegate: 'CPU' },
        runningMode: 'IMAGE', numFaces: 20,
        minFaceDetectionConfidence: 0.5, minFacePresenceConfidence: 0.5,
      });
      segmenter = await ImageSegmenter.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: base + 'models/selfie_multiclass.tflite', delegate: 'CPU' },
        runningMode: 'IMAGE', outputCategoryMask: true, outputConfidenceMasks: false,
      });
    })();
  }
  return ready;
}

// カテゴリ（selfie_multiclass_256x256）
export const CAT = { BG: 0, HAIR: 1, BODY: 2, FACE: 3, CLOTHES: 4, OTHER: 5 };

function canvasOf(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

// bitmap（向き補正済み・原寸）の一部 (sx,sy,sw,sh) を、size×size 以内に縮小して描く。
function drawRegion(bitmap, sx, sy, sw, sh, maxSide, upscale = false) {
  const s = Math.min(upscale ? 4 : 1, maxSide / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * s)), h = Math.max(1, Math.round(sh * s));
  const c = canvasOf(w, h);
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, w, h);
  return { canvas: c, scale: w / sw };
}

function landmarksToBox(lms, ox, oy, sx, sy) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of lms) {
    const x = ox + p.x * sx, y = oy + p.y * sy;
    if (x < x0) x0 = x; if (x > x1) x1 = x;
    if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

function iou(a, b) {
  const x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w), y1 = Math.min(a.y + a.h, b.y + b.h);
  const i = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  return i / (a.w * a.h + b.w * b.h - i);
}

// 顔を探す。全体で見つからない小さな顔は、重なりのあるタイルに分けて探し直す。
export async function findFaces(bitmap) {
  const W = bitmap.width, H = bitmap.height;
  const faces = [];
  const add = (box, lms) => {
    if (box.w < 8 || box.h < 8) return;
    if (faces.some((f) => iou(f.box, box) > 0.3)) return;
    faces.push({ box, lms });
  };
  const run = (sx, sy, sw, sh, maxSide, up) => {
    const { canvas } = drawRegion(bitmap, sx, sy, sw, sh, maxSide, up);
    const r = landmarker.detect(canvas);
    for (const lms of r.faceLandmarks || []) {
      const pts = lms.map((p) => ({ x: sx + p.x * sw, y: sy + p.y * sh }));
      add(landmarksToBox(lms, sx, sy, sw, sh), pts);
    }
  };
  run(0, 0, W, H, 1280);
  if (faces.length === 0 || Math.max(W, H) > 2000) {
    // 2x2 と 3x3 のタイル（50% 重ね）
    for (const n of [2, 3, 4]) {
      const tw = W / n * 1.5, th = H / n * 1.5;
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
        const sx = Math.max(0, Math.min(W - tw, (W / n) * i - (tw - W / n) / 2));
        const sy = Math.max(0, Math.min(H - th, (H / n) * j - (th - H / n) / 2));
        run(sx, sy, Math.min(tw, W), Math.min(th, H), 1024, true);
      }
      if (faces.length) break;
    }
  }
  faces.sort((a, b) => a.box.x - b.box.x);
  return faces;
}

// 顔のまわりを Selfie Multiclass で分類し、切り抜き範囲（原寸の座標）を返す。
export function autoCrop(bitmap, face, opts = {}) {
  const W = bitmap.width, H = bitmap.height;
  const fb = face.box; // ランドマークの外接矩形（眉の少し上〜顎）
  const fw = fb.w, fh = fb.h;
  const cx = fb.x + fw / 2;
  // 分類する範囲：顔の高さの 3.6 倍の正方形（上に多め）
  const side = Math.max(fw, fh) * 3.6;
  const rx = Math.max(0, cx - side / 2), ry = Math.max(0, fb.y - side * 0.38);
  const rw = Math.min(W - rx, side), rh = Math.min(H - ry, side);
  const { canvas, scale } = drawRegion(bitmap, rx, ry, rw, rh, 512);
  const res = segmenter.segment(canvas);
  const mask = res.categoryMask.getAsUint8Array().slice();
  const mw = res.categoryMask.width, mh = res.categoryMask.height;
  res.close();
  const seg = { mask, mw, mh, rx, ry, scale };
  const rect = decideRect(seg, face, W, H, opts);
  return { rect, seg };
}

// 画素の分類から範囲を決める（純粋な計算。テストしやすいよう分けてある）
export function decideRect(seg, face, W, H, opts = {}) {
  const { mask, mw, mh, rx, ry, scale } = seg;
  const fb = face.box, fw = fb.w, fh = fb.h;
  const toM = (x, y) => [Math.round((x - rx) * scale), Math.round((y - ry) * scale)];
  const toI = (mx, my) => [rx + mx / scale, ry + my / scale];
  const at = (mx, my) => (mx < 0 || my < 0 || mx >= mw || my >= mh) ? 0 : mask[my * mw + mx];
  const chinY = fb.y + fh; // ランドマークの最下点 ≒ 顎
  const [mcx] = toM(fb.x + fw / 2, 0);
  const [, mChin] = toM(0, chinY);
  const [, mTop] = toM(0, fb.y);
  const halfW = Math.max(2, Math.round(fw * scale * 0.5));

  // 1) 頭（顔＋髪）につながる領域を、顔の中心から塗りつぶしで求める
  const head = new Uint8Array(mw * mh);
  const [sx0, sy0] = toM(fb.x + fw / 2, fb.y + fh * 0.45);
  const stack = [];
  const isHeadCat = (c) => c === 1 || c === 3 || c === 5; // 髪・顔の肌・アクセサリー
  // 顔の楕円の内側は、分類によらず頭として扱う（眼鏡やマスクで欠けないように）
  for (let my = 0; my < mh; my++) for (let mx = 0; mx < mw; mx++) {
    const [x, y] = toI(mx, my);
    const dx = (x - (fb.x + fw / 2)) / (fw / 2), dy = (y - (fb.y + fh / 2)) / (fh / 2);
    if (dx * dx + dy * dy <= 1) { head[my * mw + mx] = 1; stack.push(my * mw + mx); }
  }
  if (sx0 >= 0 && sy0 >= 0 && sx0 < mw && sy0 < mh) stack.push(sy0 * mw + sx0);
  // 首から下へ髪が伸びても、肩より下には広げない
  const limitY = mChin + Math.round(fh * scale * 0.9);
  while (stack.length) {
    const i = stack.pop();
    const x = i % mw, y = (i - x) / mw;
    for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
      if (nx < 0 || ny < 0 || nx >= mw || ny >= mh || ny > limitY) continue;
      const j = ny * mw + nx;
      if (head[j]) continue;
      if (isHeadCat(mask[j])) { head[j] = 1; stack.push(j); }
    }
  }

  // 2) 衣装の上端：顔の幅 ±80% の列で、顎より下で衣装が最初に十分現れる行
  let clothesTop = Infinity;
  const colL = mcx - Math.round(halfW * 1.3), colR = mcx + Math.round(halfW * 1.3);
  const cols = colR - colL + 1;
  for (let my = Math.max(0, mChin - Math.round(fh * scale * 0.15)); my < mh; my++) {
    let n = 0;
    for (let mx = colL; mx <= colR; mx++) if (at(mx, my) === 4) n++;
    if (n >= Math.max(2, cols * 0.02)) { clothesTop = toI(0, my)[1]; break; }
  }

  // 3) 頭の領域の外接矩形
  let hx0 = Infinity, hy0 = Infinity, hx1 = -Infinity, hy1 = -Infinity;
  const [, mClothes] = Number.isFinite(clothesTop) ? toM(0, clothesTop) : [0, Infinity];
  for (let my = 0; my < mh; my++) {
    if (my >= mClothes) break;
    for (let mx = 0; mx < mw; mx++) if (head[my * mw + mx]) {
      if (mx < hx0) hx0 = mx; if (mx > hx1) hx1 = mx;
      if (my < hy0) hy0 = my; if (my > hy1) hy1 = my;
    }
  }
  let [x0, y0] = toI(hx0, hy0);
  let [x1] = toI(hx1 + 1, 0);
  // 手・袖・ぬいぐるみなどが髪や装飾とつながって広がりすぎないよう、頭として妥当な幅と高さに抑える
  x0 = Math.max(x0, fb.x + fw / 2 - fw * 1.0);
  x1 = Math.min(x1, fb.x + fw / 2 + fw * 1.0);
  y0 = Math.max(y0, fb.y - fh * 1.1);
  // 髪が取れなかったとき（坊主・帽子・分類の失敗）の最低限：額の上に顔の高さの 45%
  y0 = Math.min(y0, fb.y - fh * 0.45);
  x0 = Math.min(x0, fb.x - fw * 0.08);
  x1 = Math.max(x1, fb.x + fw * 1.08);

  // 4) 下端：衣装の直前。衣装が無ければ顎の下に顔の高さの 35%
  const pad = fh * (opts.pad ?? 0.06);
  let y1;
  if (Number.isFinite(clothesTop)) {
    y1 = clothesTop - fh * 0.02;
    y1 = Math.max(y1, chinY + fh * 0.04); // 顎は必ず残す
    y1 = Math.min(y1, chinY + fh * 0.6);
  } else {
    y1 = chinY + fh * 0.35;
  }
  y0 -= pad; x0 -= pad; x1 += pad;

  let r = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  if (opts.ratio) r = fitRatio(r, opts.ratio, W, H);
  return clampRect(r, W, H);
}

// 縦横比を合わせる。縦に伸ばすときは上へ（下は衣装側なので伸ばさない）。
export function fitRatio(r, ratio, W, H) {
  const cur = r.w / r.h;
  let { x, y, w, h } = r;
  if (cur < ratio) { // 横を広げる
    const nw = h * ratio; x -= (nw - w) / 2; w = nw;
    if (w > W) { w = W; const nh = w / ratio; y += h - nh; h = nh; x = 0; }
    if (x < 0) x = 0; if (x + w > W) x = W - w;
  } else { // 縦を広げる（上へ）
    const nh = w / ratio; y -= nh - h; h = nh;
    if (y < 0) { // 上が足りなければ横を詰める
      const over = -y; y = 0; h -= over; const nw = h * ratio; x += (w - nw) / 2; w = nw;
    }
  }
  return { x, y, w, h };
}

export function clampRect(r, W, H) {
  const x = Math.max(0, Math.round(r.x)), y = Math.max(0, Math.round(r.y));
  const x1 = Math.min(W, Math.round(r.x + r.w)), y1 = Math.min(H, Math.round(r.y + r.h));
  return { x, y, w: Math.max(1, x1 - x), h: Math.max(1, y1 - y) };
}
