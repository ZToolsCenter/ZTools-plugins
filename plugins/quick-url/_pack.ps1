Add-Type -AssemblyName System.IO.Compression.FileSystem
$dir = $PSScriptRoot
$out = "$dir\quick-url.zpx"
if (Test-Path $out) { Remove-Item $out }

$z = [System.IO.Compression.ZipFile]::Open($out, "Create")

$files = @(
    @{Path="$dir\plugin.json"; Name="plugin.json"},
    @{Path="$dir\preload.js"; Name="preload.js"},
    @{Path="$dir\index.html"; Name="index.html"},
    @{Path="$dir\styles.css"; Name="styles.css"},
    @{Path="$dir\app.js"; Name="app.js"},
    @{Path="$dir\logo.png"; Name="logo.png"},
    @{Path="$dir\icon-open.png"; Name="icon-open.png"},
    @{Path="$dir\icon-bookmark.png"; Name="icon-bookmark.png"},
    @{Path="$dir\icon-fav.png"; Name="icon-fav.png"},
    @{Path="$dir\icon-google.png"; Name="icon-google.png"},
    @{Path="$dir\icon-bing.png"; Name="icon-bing.png"},
    @{Path="$dir\icon-baidu.png"; Name="icon-baidu.png"},
    @{Path="$dir\lib\url-parser.js"; Name="lib/url-parser.js"},
    @{Path="$dir\lib\bookmarks.js"; Name="lib/bookmarks.js"},
    @{Path="$dir\lib\dynamic-features.js"; Name="lib/dynamic-features.js"},
    @{Path="$dir\lib\opener.js"; Name="lib/opener.js"},
    @{Path="$dir\lib\search-engines.js"; Name="lib/search-engines.js"},
    @{Path="$dir\lib\clipboard.js"; Name="lib/clipboard.js"}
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
