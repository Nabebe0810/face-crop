@echo off
rem Starts the video downloader on this PC. First run downloads yt-dlp, FFmpeg and Deno.
title Video Downloader
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0downloader\start.ps1" %*
if errorlevel 1 if not defined FC_NO_PAUSE pause
