# 動画の保存ツールを起動する。必要な道具が無ければ公式の配布元から取り、SHA-256 を照合してから使う。
# 置き場所：%LOCALAPPDATA%\face-crop-downloader（消せば元に戻る。管理者の権限は要らない）
# -Auto：PC の起動時の裏での起動（画面は開かない）。-Autostart on/off：その自動の起動の切り替え
param([switch]$SetupOnly, [switch]$Auto, [ValidateSet('', 'on', 'off')][string]$Autostart = '')
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}

$base = Join-Path $env:LOCALAPPDATA 'face-crop-downloader'
$bin = Join-Path $base 'bin'
$tmp = Join-Path $base 'tmp'
$app = Join-Path $base 'app'
$gh = 'https://github.com'
$flag = Join-Path $base 'autostart.txt'
$link = Join-Path ([Environment]::GetFolderPath('Startup')) 'face-crop-downloader.lnk'

# Windows の「スタートアップ」に近道を置く・消す（タスク マネージャーの「スタートアップ アプリ」からも止められる）
function Set-Autostart($on) {
  if ($on) {
    New-Item -ItemType Directory -Force (Split-Path $link) | Out-Null
    $l = (New-Object -ComObject WScript.Shell).CreateShortcut($link)
    $l.TargetPath = Join-Path $PSHOME 'powershell.exe'
    $l.Arguments = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$(Join-Path $app 'downloader\start.ps1')`" -Auto"
    $l.WorkingDirectory = $base
    $l.WindowStyle = 7
    $l.Description = 'URL から動画を保存するツール'
    $l.Save()
    Set-Content $flag 'on' -Encoding ASCII
  } else {
    if (Test-Path $link) { Remove-Item $link -Force }
    Set-Content $flag 'off' -Encoding ASCII
  }
}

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

$site = 'http://127.0.0.1:8765'
function Get-Running { try { return Invoke-RestMethod "$site/api/jobs" -TimeoutSec 3 } catch { return $null } }

try {
  if ($Autostart) { Set-Autostart ($Autostart -eq 'on'); exit 0 }

  # 起動したままなら、保存の途中は画面を開くだけにする。途中でなければ終わらせ、新しい版で始め直す
  $now = Get-Running
  if ($now -and $now.app -eq 'face-crop-downloader' -and -not $SetupOnly) {
    if ($Auto) { exit 0 }
    if (@($now.jobs | Where-Object { $_.state -in 'waiting', 'running' }).Count) {
      if (-not $env:FC_NO_BROWSER) { Start-Process "$site/download.html" }
      exit 0
    }
    try { Invoke-RestMethod "$site/api/quit" -Method Post -Headers @{ Origin = $site } -ContentType 'application/json' -Body '{}' -TimeoutSec 5 | Out-Null } catch {}
    foreach ($i in 1..20) { if (-not (Get-Running)) { break }; Start-Sleep -Milliseconds 300 }
  }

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

  # 展開したフォルダを消しても動くよう、決まった場所に写して、そこから動かす
  $root = Split-Path $PSScriptRoot
  if ($root -ne $app) {
    & robocopy.exe $root $app /MIR /XD .git .github tests /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw 'ツールを写せませんでした' }
  }
  if ($SetupOnly) { Write-Host '準備ができました'; exit 0 }

  # 初回は自動の起動をオンにする。画面でオフにしたら、その後もオフのまま
  if (-not $Auto -and -not ((Test-Path $flag) -and (Get-Content $flag -TotalCount 1) -eq 'off')) { Set-Autostart $true }

  # 本体は画面を出さずに動かす。この窓を閉じても止まらない（終わらせるのは保存の画面の「ツールを終了」）
  $env:FC_BIN = $bin
  $env:FC_BASE = $base
  if ($Auto) { $env:FC_NO_BROWSER = '1' }
  $log = Join-Path $base 'server.log'
  $err = Join-Path $base 'server-error.log'
  $server = Join-Path $app 'downloader\server.mjs'
  $p = Start-Process $deno -WindowStyle Hidden -PassThru -RedirectStandardOutput $log -RedirectStandardError $err -ArgumentList "run --quiet --no-prompt --allow-net=127.0.0.1 --allow-read --allow-write --allow-env --allow-sys --allow-run `"$server`""
  $ok = $false
  foreach ($i in 1..60) {
    if (Get-Running) { $ok = $true; break }
    if ($p.HasExited) { break }
    Start-Sleep -Milliseconds 500
  }
  if (-not $ok) { throw ("ツールが動きませんでした。" + ((Get-Content $err -Encoding UTF8 -ErrorAction SilentlyContinue) -join "`n")) }
  Write-Host '起動しました。この窓は閉じてかまいません。'
  exit 0
} catch {
  Write-Host "起動できませんでした：$($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
