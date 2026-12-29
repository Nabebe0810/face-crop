# face-crop

顔まわりの切り抜き（`index.html`）と、動画の上下トリミング・消音（`video.html`）の静的な Web アプリ。仕様と画質の決まりは `README.md`。

## 起動と確認

ビルドと依存の導入は無い（`package.json` も置かない。ライブラリは `vendor/` に同梱）。

| 目的 | コマンド |
|---|---|
| 起動 | `python3 -m http.server` → `http://localhost:8000/`（`file://` では動かない） |
| 確認 | `node tests/smoke.cjs [顔が写った JPEG]`（Node・Playwright と Chromium・ffmpeg が要る。クラウドのセッションには入っている） |
| 保存の機能の確認 | `node tests/download.mjs --ui`（yt-dlp・ffmpeg・Playwright が要る） |

- 顔の検出と保存を確かめるときは、公開ライセンスの画像をリポジトリの外に置いて渡す。
- 確認できないもの：Safari・スマホの実機、ファイル選択画面からの上書き保存、X からの貼り付けと原寸の取り直し。PR に「未確認」と書く。

## このリポジトリの決まり

- 公開リポジトリで、GitHub Pages で配信する。利用者の画像・動画や個人情報は入れない。
- `sw.js`：アプリのファイルを足したら `FILES` に載せ、配信するファイルを変えたら `V` の番号を上げる。
- 画像・動画は端末の中だけで処理する。サーバー・API・課金を足さない。
  - 例外：URL から動画を保存する機能だけは、自分の PC の中（127.0.0.1）で動くツール `downloader/` を使う。
- `vendor/` は書き換えない。足すときは `vendor/LICENSES.md` にライセンスを書く。
