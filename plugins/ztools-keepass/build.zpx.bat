@echo off
REM Build ztools-keepass.zpx (KeeWeb bundle version, v1.1.0+)
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0build.zpx.ps1"
pause
