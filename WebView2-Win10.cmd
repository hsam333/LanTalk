@echo off
setlocal
if not exist "%~dp0WebView2\msedgewebview2.exe" exit /b 2
icacls "%~dp0WebView2" /grant "*S-1-15-2-2:(OI)(CI)(RX)" "*S-1-15-2-1:(OI)(CI)(RX)"
if errorlevel 1 exit /b 1
echo WebView2 folder read/execute permissions applied.
exit /b 0
