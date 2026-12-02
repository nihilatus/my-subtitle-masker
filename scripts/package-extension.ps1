<#
.SYNOPSIS
  Creates a clean Chrome Web Store submission ZIP for Subtitle Masker.
.DESCRIPTION
  Runs unit tests (if Node.js is available) and the MV3 compliance verifier,
  then packages ONLY the runtime files required by Chrome into
  dist/subtitle-masker-v<version>.zip.
#>

[CmdletBinding()]
param(
    [switch]$SkipTests
)

$ErrorActionPreference = 'Stop'

$RootDir = Split-Path -Parent $PSScriptRoot
Set-Location $RootDir

if (-not $SkipTests) {
    Write-Host '==> Running MV3 & static compliance check...' -ForegroundColor Cyan
    python test/verify_extension.py
    if ($LASTEXITCODE -ne 0) {
        throw 'verify_extension.py failed. Aborting package.'
    }

    if (Get-Command node -ErrorAction SilentlyContinue) {
        Write-Host '==> Running unit tests...' -ForegroundColor Cyan
        node --test test/geometry.test.mjs test/text-detector.test.mjs test/frame-scheduler.test.mjs
        if ($LASTEXITCODE -ne 0) {
            throw 'Unit tests failed. Aborting package.'
        }
    } else {
        Write-Warning 'Node.js not found; skipping unit tests.'
    }
}

$Manifest = Get-Content -Path (Join-Path $RootDir 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$Version = $Manifest.version
if (-not $Version) {
    throw 'Could not read version from manifest.json'
}

$DistDir = Join-Path $RootDir 'dist'
New-Item -ItemType Directory -Path $DistDir -Force | Out-Null

$ZipPath = Join-Path $DistDir "subtitle-masker-v$Version.zip"
if (Test-Path $ZipPath) {
    Remove-Item $ZipPath -Force
}

# Whitelist ONLY files and directories required by Chrome at runtime
$IncludeItems = @(
    'manifest.json',
    'icons',
    'popup',
    'content',
    'shared'
)

$StagingDir = Join-Path ([System.IO.Path]::GetTempPath()) ("subtitle-masker-pkg-" + [System.Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $StagingDir -Force | Out-Null

try {
    foreach ($item in $IncludeItems) {
        $src = Join-Path $RootDir $item
        if (-not (Test-Path $src)) {
            throw "Required runtime path not found: $item"
        }
        Copy-Item -Path $src -Destination $StagingDir -Recurse -Force
    }

    # Remove OS junk files if any slipped into whitelisted folders
    Get-ChildItem -Path $StagingDir -Recurse -Force -Include '.DS_Store', 'Thumbs.db', '*.map' | Remove-Item -Force -ErrorAction SilentlyContinue

    # Build ZIP with forward-slash entry paths (ZIP spec & Chrome Web Store friendly)
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem

    $zip = [System.IO.Compression.ZipFile]::Open($ZipPath, [System.IO.Compression.ZipArchiveMode]::Create)
    try {
        $files = Get-ChildItem -Path $StagingDir -Recurse -File | Sort-Object FullName
        foreach ($file in $files) {
            $relPath = $file.FullName.Substring($StagingDir.Length + 1).Replace('\', '/')
            [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
                $zip,
                $file.FullName,
                $relPath,
                [System.IO.Compression.CompressionLevel]::Optimal
            ) | Out-Null
        }
    } finally {
        $zip.Dispose()
    }

    # Report packaged contents
    $zipInfo = Get-Item $ZipPath
    $sizeKB = [Math]::Round($zipInfo.Length / 1KB, 2)
    Write-Host "`n==> Packaged successfully: $ZipPath ($sizeKB KB)" -ForegroundColor Green

    $verifyZip = [System.IO.Compression.ZipFile]::OpenRead($ZipPath)
    try {
        Write-Host "`nIncluded entries ($($verifyZip.Entries.Count) files):" -ForegroundColor Cyan
        foreach ($entry in ($verifyZip.Entries | Sort-Object FullName)) {
            Write-Host "  - $($entry.FullName)"
        }
    } finally {
        $verifyZip.Dispose()
    }
} finally {
    if (Test-Path $StagingDir) {
        Remove-Item $StagingDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}
