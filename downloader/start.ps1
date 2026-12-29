# 動画の保存ツールを起動する。必要な道具が無ければ公式の配布元から取り、SHA-256 を照合してから使う。
# 置き場所：%LOCALAPPDATA%\face-crop-downloader（消せば元に戻る。管理者の権限は要らない）
param([switch]$SetupOnly)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}

$base = Join-Path $env:LOCALAPPDATA 'face-crop-downloader'
$bin = Join-Path $base 'bin'
$tmp = Join-Path $base 'tmp'
$gh = 'https://github.com'

function Get-Url($url, $out) {
  & curl.exe -fsSL --retry 3 --connect-timeout 20 -o $out $url
  if ($LASTEXITCODE -ne 0) { throw "取得できませんでした：$url" }
}

# ファイルを取り、配布元の一覧にある SHA-256 と合うときだけ場所を返す
function Get-Verified($url, $sumUrl, $name) {
  $file = Join-Path $tmp $name
  $sum = Join-Path $tmp "$name.sum"
  Get-Url $url $file
  Get-Url $sumUrl $sum
  $lines = @(Get-Content $sum)
  $line = @($lines | Where-Object { $_ -match ('[ *]' + [regex]::Escape($name) + '\s*$') })
  if ($line.Count) { $text = $line[0] } else { $text = $lines -join "`n" }
  $hashes = @([regex]::Matches($text, '\b[0-9A-Fa-f]{64}\b') | ForEach-Object { $_.Value })
  if ($hashes.Count -ne 1) { throw "照合用の値が見つかりません：$name" }
  if ((Get-FileHash $file -Algorithm SHA256).Hash -ne $hashes[0]) { throw "中身が配布元と一致しません：$name" }
  return $file
}

function Install-FromZip($zip, $names) {
  $dir = Join-Path $tmp 'unzip'
  if (Test-Path $dir) { Remove-Item $dir -Recurse -Force }
  Expand-Archive $zip $dir
  foreach ($n in $names) {
    $f = Get-ChildItem $dir -Recurse -Filter $n | Select-Object -First 1
    if (-not $f) { throw "$n が見つかりません" }
    Move-Item $f.FullName (Join-Path $bin $n) -Force
  }
}

try {
  New-Item -ItemType Directory -Force $bin, $tmp | Out-Null
  $ytdlp = Join-Path $bin 'yt-dlp.exe'
  $deno = Join-Path $bin 'deno.exe'

  if (-not (Test-Path $deno)) {
    Write-Host '準備 1/3：Deno を取得しています'
    $n = 'deno-x86_64-pc-windows-msvc.zip'
    $u = "$gh/denoland/deno/releases/latest/download/$n"
    Install-FromZip (Get-Verified $u "$u.sha256sum" $n) @('deno.exe')
  }
  if (-not ((Test-Path (Join-Path $bin 'ffmpeg.exe')) -and (Test-Path (Join-Path $bin 'ffprobe.exe')))) {
    Write-Host '準備 2/3：FFmpeg を取得しています（大きいので数分かかることがあります）'
    $n = 'ffmpeg-master-latest-win64-gpl.zip'
    $u = "$gh/yt-dlp/FFmpeg-Builds/releases/download/latest"
    Install-FromZip (Get-Verified "$u/$n" "$u/checksums.sha256" $n) @('ffmpeg.exe', 'ffprobe.exe')
  }
  if (-not (Test-Path $ytdlp)) {
    Write-Host '準備 3/3：yt-dlp を取得しています'
    $u = "$gh/yt-dlp/yt-dlp-nightly-builds/releases/latest/download"
    Move-Item (Get-Verified "$u/yt-dlp.exe" "$u/SHA2-256SUMS" 'yt-dlp.exe') $ytdlp -Force
  } else {
    # サイトの仕様変更で動かなくなりやすいので、起動のたびに最新にする。失敗しても今の版で続ける
    Write-Host 'yt-dlp を最新にしています'
    $ErrorActionPreference = 'Continue'
    & $ytdlp --ignore-config --update-to nightly 2>&1 | Select-Object -Last 1 | ForEach-Object { Write-Host "  $_" }
    $ErrorActionPreference = 'Stop'
  }
  Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
  if ($SetupOnly) { Write-Host '準備ができました'; exit 0 }

  $env:FC_BIN = $bin
  & $deno run --quiet --no-prompt --allow-net=127.0.0.1 --allow-read --allow-write --allow-env --allow-sys --allow-run (Join-Path $PSScriptRoot 'server.mjs')
  exit $LASTEXITCODE
} catch {
  Write-Host "起動できませんでした：$($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
