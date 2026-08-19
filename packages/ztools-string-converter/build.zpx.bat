@echo off
REM Build ztools-string-converter.zpx
cd /d "%~dp0"

set ZIP_NAME=ztools-string-converter.zpx
set TMP_ZIP=ztools-string-converter-tmp.zip

if exist "%TMP_ZIP%" del "%TMP_ZIP%"
if exist "%ZIP_NAME%" del "%ZIP_NAME%"

echo Building plugin package...
powershell -NoProfile -Command "Compress-Archive -Path 'plugin.json','preload.js','index.html','index.js','logo.png' -DestinationPath '%TMP_ZIP%' -Force"

if exist "%TMP_ZIP%" (
    ren "%TMP_ZIP%" "%ZIP_NAME%"
    echo.
    echo [OK] Generated: %ZIP_NAME%
    for %%A in ("%ZIP_NAME%") do echo Size: %%~zA bytes
    echo.
    echo Drag %ZIP_NAME% into ZTools "Import Local Plugin".
) else (
    echo.
    echo [ERR] Build failed. Check if source files exist.
)

pause
