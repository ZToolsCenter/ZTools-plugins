Add-Type -AssemblyName System.IO.Compression.FileSystem
$dir = $PSScriptRoot
$out = "$dir\quick-calc.zpx"
if (Test-Path $out) { Remove-Item $out }

$z = [System.IO.Compression.ZipFile]::Open($out, "Create")

$files = @(
    @{Path="$dir\plugin.json"; Name="plugin.json"},
    @{Path="$dir\preload.js"; Name="preload.js"},
    @{Path="$dir\index.html"; Name="index.html"},
    @{Path="$dir\styles.css"; Name="styles.css"},
    @{Path="$dir\app.js"; Name="app.js"},
    @{Path="$dir\logo.png"; Name="logo.png"},
    @{Path="$dir\lib\calculator.js"; Name="lib/calculator.js"},
    @{Path="$dir\lib\matcher.js"; Name="lib/matcher.js"},
    @{Path="$dir\lib\history.js"; Name="lib/history.js"}
)

foreach ($f in $files) {
    if (-not (Test-Path $f.Path)) {
        throw "Missing required plugin file: $($f.Path)"
    }
    $bytes = [System.IO.File]::ReadAllBytes($f.Path)
    $entry = $z.CreateEntry($f.Name)
    $entry.LastWriteTime = [DateTime]::Now
    $stream = $entry.Open()
    $stream.Write($bytes, 0, $bytes.Length)
    $stream.Close()
    $stream.Dispose()
}

$z.Dispose()
Write-Host "OK"
