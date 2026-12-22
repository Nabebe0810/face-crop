# 顔まわりトリミング

X の画像をコピーして貼り付けると、顔を見つけ、顔と髪を欠かさず衣装が入らない範囲を自動で決めて切り抜く Web アプリ。
処理はすべてブラウザの中で行う。サーバー・API・課金は無い（GitHub Pages の静的なファイルだけで動く）。

## 使い方
1. X で画像を右クリック →「画像をコピー」（スマホは長押し →「コピー」）。
2. このページで Ctrl+V / ⌘V（スマホは貼り付けの枠を長押し →「ペースト」）。何枚でも続けて貼れる。
3. 一覧の画像を押すと範囲を手で直せる。縦横比と余白は上の欄で一括で変えられる。
4. 「選んだ顔を ZIP で保存」か「フォルダに保存」（Chrome・Edge）。1 件ずつの保存もできる。

## 画質の扱い
| 入力 | 保存 | 画質 |
|---|---|---|
| X の画像（貼り付け・ドラッグ） | 貼り付けに含まれる URL から `name=orig`（X が持つ最大の画像）を取り直し、JPEG のまま切る | 再圧縮なし（jpegtran の無劣化切り抜き）。EXIF・色の情報も残る |
| JPEG のファイル | 同上 | 同上 |
| 原寸を取れなかった貼り付け・PNG・WebP・HEIC | PNG | 画素はそのまま（PNG は可逆）。ただし貼り付けた画像はブラウザが表示用に持つ大きさ |

JPEG の無劣化切り抜きは 8〜16px の格子に揃える必要があるため、左上が最大 15px 広がることがある（衣装の側＝下には広げない）。編集画面の点線が実際に保存される範囲。

## 範囲の決め方
1. MediaPipe Face Landmarker で顔を探す（小さな顔はタイルに分けて拡大して探し直す）。
2. 顔のまわりを MediaPipe Selfie Multiclass で画素ごとに「髪・顔の肌・体の肌・衣装・背景・装飾」に分ける。
3. 顔から髪・顔の肌・装飾につながる領域を塗りつぶして頭の範囲にする（首から下には伸ばさない）。
4. 下端は、顎より下で衣装が現れる行の直前。顎は必ず残す。衣装が無ければ顎の下に顔の高さの 35%。
5. 余白と縦横比を足す。縦に伸ばすときは上へ（下は衣装側なので伸ばさない）。

## 苦手なもの
- 横顔・後ろ姿・顔が小さい全身写真（自動で見つからないことがある →「範囲を追加」で手動）。
- イラスト・アニメ絵（モデルが実写向け）。
- 襟が顎の横まで来る服は、顎を優先するため襟の端が少し入る。

## 動画の下をトリミング（`video.html`）
MP4・MOV を開き、右のバー（または映像の上の線）を上下して、線より下を切り落とす。サーバー・API・課金は無い。

- **画質**：再圧縮しない。H.264 / HEVC の設定（SPS）が持つ「表示範囲」と MP4 側の寸法だけを書き換える。映像と音声のデータは変えないので、数秒で終わり、ファイルの大きさもほぼ変わらない。
- **注意**：切った部分は表示されなくなるだけで、データはファイルに残る（専用の道具で戻せる）。見られて困る物を隠す用途には使わない。
- **保存**：Chrome・Edge（パソコン）は元のファイルに上書き。それ以外は同じ名前でダウンロード。どちらも、保存の前に書き出した動画を開き、大きさと絵が元と一致するかを確かめる。
- **切れる単位**：2px（インターレースは 4px）。
- **非対応**：VP9・AV1、空間ビデオ、上下逆さま（180°・270° 回転）や左右反転で記録された動画、途中で大きさが変わる動画。HEVC はブラウザが再生できる環境だけ。

## ファイル
- `video.html` `css/video.css` `js/video.js`：動画のページ。`js/mp4crop.js`：MP4 の書き換え（依存なし）
- `index.html` `css/` `js/`：アプリ本体（ビルド不要）
- `vendor/`：MediaPipe・モデル・jpegtran（libjpeg-turbo 3.1.2 を Emscripten で WebAssembly に変換したもの）・JSZip。ライセンスは `vendor/LICENSES.md`
- `sw.js`：一度開けばオフラインでも動くようにする

ローカルで試すとき：`python3 -m http.server` をこのフォルダで動かし、`http://localhost:8000/` を開く（`file://` では動かない）。

## jpegtran の作り方（再現用）
```
emcmake cmake libjpeg-turbo -DWITH_SIMD=0 -DENABLE_SHARED=0 -DWITH_TURBOJPEG=0 -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_EXE_LINKER_FLAGS="-sMODULARIZE=1 -sEXPORT_NAME=createJpegtran -sEXPORTED_RUNTIME_METHODS=FS,callMain -sINVOKE_RUN=0 -sALLOW_MEMORY_GROWTH=1 -sEXIT_RUNTIME=0 -sENVIRONMENT=web,worker,node -sFORCE_FILESYSTEM=1 -sSINGLE_FILE=1"
emmake make jpegtran-static   # → jpegtran-static.js を vendor/jpegtran.js に
```
