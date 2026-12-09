#Requires -Version 7.4
[CmdletBinding()]
param([string] $OutputDirectory)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
if (!$OutputDirectory) { $OutputDirectory = Join-Path $repo 'dist\desktop' }
$destination = [IO.Directory]::CreateDirectory([IO.Path]::GetFullPath($OutputDirectory)).FullName
$version = (Get-Content -LiteralPath (Join-Path $repo 'package.json') -Raw | ConvertFrom-Json).version
$builder = Join-Path $repo 'node_modules\.bin\electron-builder.cmd'
if (!(Test-Path -LiteralPath $builder -PathType Leaf)) { throw '请先在仓库根目录运行 npm ci。' }

& (Join-Path $PSScriptRoot 'Build-Native.ps1')
Push-Location -LiteralPath $repo
try {
    & $builder --win nsis --x64 --publish never "--config.directories.output=$destination"
    if ($LASTEXITCODE -ne 0) { throw 'Electron 安装版打包失败。' }
} finally { Pop-Location }

$unpacked = Join-Path $destination 'win-unpacked'
$stage = [IO.Directory]::CreateDirectory((Join-Path $destination ('.portable-' + [Guid]::NewGuid().ToString('N')))).FullName
$archive = Join-Path $destination "CursorStudio-Portable-v$version-Win11-x64.zip"
$temporaryArchive = Join-Path $stage 'portable.zip'
try {
    $portable = [IO.Directory]::CreateDirectory((Join-Path $stage 'CursorStudio-Portable')).FullName
    Copy-Item -LiteralPath $unpacked -Destination (Join-Path $portable 'app') -Recurse
    Copy-Item -LiteralPath (Join-Path $repo 'dist\native\CursorStudio.Update.exe') -Destination (Join-Path $portable 'CursorStudio.exe')
    [IO.File]::WriteAllText((Join-Path $portable '.cursorstudio-portable'), 'Cursor Studio portable v1')
    [IO.Compression.ZipFile]::CreateFromDirectory($portable, $temporaryArchive, [IO.Compression.CompressionLevel]::Optimal, $true)
    [IO.File]::Move($temporaryArchive, $archive, $true)
} finally {
    $resolved = (Resolve-Path -LiteralPath $stage).Path
    if ($resolved.StartsWith($destination.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase) -and
        (Split-Path -Leaf $resolved) -match '^\.portable-[a-f0-9]{32}$') {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}

Get-Item -LiteralPath $archive, (Join-Path $destination "CursorStudio-Setup-v$version-Win11-x64.exe")
