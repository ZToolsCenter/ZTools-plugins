# Build ztools-keepass.zpx
# Stage runtime files preserving folder structure, compress with forward-slash entry
# names (ZIP spec; Compress-Archive on PS5.1 writes backslashes that some extractors
# reject), then verify the entry list.
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root

$zipName = "ztools-keepass.zpx"
$stage   = Join-Path $env:TEMP "ztools-keepass-pkg"

if (Test-Path $zipName) { Remove-Item $zipName -Force }
if (Test-Path $stage)   { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Path $stage | Out-Null
New-Item -ItemType Directory -Path (Join-Path $stage "icons") | Out-Null

$files = @("plugin.json","preload.js","index.html","index.js","keeweb.css","keeweb-bundle.js","logo.png","CHANGELOG.md","THIRD-PARTY-NOTICE.md")
foreach ($f in $files) {
    if (-not (Test-Path $f)) { throw "missing required file: $f" }
    Copy-Item $f (Join-Path $stage $f)
}
Copy-Item "icons\favicon-32x32.png"     (Join-Path $stage "icons\favicon-32x32.png")
Copy-Item "icons\apple-touch-icon.png"  (Join-Path $stage "icons\apple-touch-icon.png")

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$fs  = [System.IO.File]::Create((Join-Path $root $zipName))
$zip = New-Object System.IO.Compression.ZipArchive($fs, [System.IO.Compression.ZipArchiveMode]::Create)
try {
    Get-ChildItem $stage -Recurse -File | ForEach-Object {
        $rel   = $_.FullName.Substring($stage.Length + 1).Replace('\', '/')
        $entry = $zip.CreateEntry($rel, [System.IO.Compression.CompressionLevel]::Optimal)
        $es = $entry.Open()
        $bytes = [System.IO.File]::ReadAllBytes($_.FullName)
        $es.Write($bytes, 0, $bytes.Length)
        $es.Close()
    }
}
finally { $zip.Dispose(); $fs.Dispose() }

$read = [System.IO.Compression.ZipFile]::OpenRead((Join-Path $root $zipName))
Write-Host ("[OK] {0}  ({1} bytes)" -f $zipName, (Get-Item $zipName).Length)
Write-Host "--- entries ---"
$read.Entries | ForEach-Object { Write-Host ("  {0}  {1}" -f $_.FullName, $_.Length) }
$read.Dispose()
Remove-Item $stage -Recurse -Force
