# 顔まわりトリミング

X の画像をコピーして貼り付けると、顔を見つけ、顔と髪を欠かさず衣装が入らない範囲を自動で決めて切り抜く Web アプリ。
画像と動画の処理はすべてブラウザの中で行う。サーバー・API・課金は無い（GitHub Pages の静的なファイルだけで動く。URL から動画を保存する機能だけは、自分の PC で小さなツールを動かす）。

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

## 動画の上下をトリミング・音を消す（`video.html`）
MP4・MOV を開き、右のバーのつまみ（または映像の上の線）を上下して、2 本の線の間を残す。音も基本で消す（「音を消して保存」のチェックを外すと残る。切らずに音だけを消すこともできる）。サーバー・API・課金は無い。

- **下だけを切る・音だけを消す**：再圧縮しない。H.264 / HEVC の設定（SPS）が持つ「表示範囲」と MP4 側の寸法だけを書き換える。映像のデータは変えないので、数秒で終わり、ファイルの大きさもほぼ変わらない。
- **上を切る（上下の両方も）**：H.264 で書き直す（QP 18。指定できないブラウザでは元の 2 倍のビットレート）。時間は動画の長さと端末しだいで、ファイルの大きさも変わる。切った部分のデータは残らない。下と同じ方法で上を切ると、Chrome が位置を無視して下を切ってしまうため（2026-12-23 に確認）。
- **注意（下だけのとき）**：切った部分は表示されなくなるだけで、データはファイルに残る（専用の道具で戻せる）。見られて困る物を隠す用途には使わない。
- **消音**：（下だけのとき・音だけのとき）音声トラックを全部外し、音のデータも 0 で塗りつぶす（上書きすると戻せない）。ファイルの大きさはほぼ変わらない。
- **保存**：Chrome・Edge（パソコン）は元のファイルに上書き。それ以外は同じ名前でダウンロード。どちらも、保存の前に書き出した動画を開き、大きさと絵が元と一致するかを確かめる。
- **切れる単位**：2px（インターレースは 4px）。
- **非対応**：VP9・AV1、空間ビデオ、上下逆さま（180°・270° 回転）や左右反転で記録された動画、途中で大きさが変わる動画。上を切るときは HDR も非対応。HEVC はブラウザが再生できる環境だけ。

## URL から動画を保存する（`download.html`・Windows）
YouTube・X・ニコニコ動画・TikTok など、[yt-dlp が対応するサイト](https://github.com/yt-dlp/yt-dlp/blob/master/supportedsites.md)の動画を、URL を貼るだけで PC に保存する。GitHub Pages だけでは動かず、PC の中で動く小さなツール（`downloader/`）が要る。公開のサーバー・有料の API は使わない。

1. リポジトリの ZIP を展開し、`download.bat` をダブルクリックする。初回だけ yt-dlp・FFmpeg・Deno を公式の配布元から取り、SHA-256 を照合する（置き場所は `%LOCALAPPDATA%\face-crop-downloader`。管理者の権限は不要）。
2. 開いた画面に URL を貼ると、すぐ始まる。保存先は `ダウンロード\保存した動画`。
3. 起動が済むと黒い窓は自動で閉じ、ツールは見えない所で動き続ける。終わらせるときは画面の「ツールを終了」を押す（3 時間使わなければ自分で終わる）。うまく動かないときの記録は `%LOCALAPPDATA%\face-crop-downloader\server-error.log`。

- **画質**：「最高画質」は、サイトが配る中でいちばん良い映像と音声を選び、再圧縮せずに 1 つのファイルに入れる。形式は動画しだいで MP4・MKV・WebM。「編集しやすい MP4」は H.264 を優先する（これも再圧縮なし。解像度は下がることがある）。保存した後に実際の解像度と形式を表示し、サイトにもっと上の解像度があれば知らせる。
- **ログインが要る動画**：Firefox でそのサイトにログインし、「Firefox のログインを使う」をオンにする。Windows の Chrome・Edge はログイン情報を外のソフトに渡さない作りなので選べない。2026-12-29 の確認では Vimeo と Reddit がログインを求めた。YouTube も回線しだいで求める。自動の取得を嫌うサイトでは、アカウントが制限されるおそれがある。
- **bilibili**：言語別（`/ja/`）・スマホ用の URL は yt-dlp の専用の読み取りに合わないので、標準の URL に直してから渡す。データセンターの回線からは HTTP 412 で拒まれる。ログインしないと上の画質が出ないことがあり、そのときは画面で知らせる。
- **保存できないもの**：DRM で保護された動画（Netflix・Amazon プライムビデオなど）、配信中のライブ。1 つの URL に動画が 21 本以上あるときは先頭の 20 本だけ。
- **動かなくなったら**：サイトの仕様変更が多い。`download.bat` を開き直すと yt-dlp が最新（nightly）になる。
- **安全**：`127.0.0.1` だけで待ち受け、ほかのサイトのページからの操作は断る。
- **確認**：`node tests/download.mjs --ui`（yt-dlp・FFmpeg・Playwright が要る）。Windows での起動は GitHub Actions（`.github/workflows/download.yml`）で確かめる。

## ファイル
- `download.html` `css/download.css` `js/download.js`：保存のページ。`download.bat` `downloader/`：PC で動かすツール
- `video.html` `css/video.css` `js/video.js`：動画のページ。`js/mp4crop.js`：MP4 の書き換え（依存なし）。`js/reencode.js`：上を切るときの書き直し（`vendor/mediabunny.min.mjs` を使う）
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
