#Requires -Version 7.4
[CmdletBinding()]
param([Parameter(Mandatory)] [string] $OutputDirectory, [string] $WebViewSdkPackage,
    [ValidatePattern('^[a-fA-F0-9]{40}$')] [string] $SigningThumbprint, [string] $TimestampUrl)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$runtime = Join-Path $repo 'runtime'
$library = Join-Path $repo 'library'
$webview = Join-Path $repo 'webview'
$sdk = if ($WebViewSdkPackage) { $WebViewSdkPackage } else { Join-Path $webview 'microsoft.web.webview2.1.0.4370.26.nupkg' }
$destination = [IO.Directory]::CreateDirectory([IO.Path]::GetFullPath($OutputDirectory)).FullName
$release = [IO.Directory]::CreateDirectory((Join-Path $destination 'CursorStudio-WebView2-v0.5.7')).FullName
$assets = [IO.Directory]::CreateDirectory((Join-Path $release 'web')).FullName
$sdkFiles = [ordered]@{
    'lib/net462/Microsoft.Web.WebView2.Core.dll' = 'Microsoft.Web.WebView2.Core.dll'
    'lib/net462/Microsoft.Web.WebView2.WinForms.dll' = 'Microsoft.Web.WebView2.WinForms.dll'
    'build/native/x64/WebView2Loader.dll' = 'WebView2Loader.dll'
    'LICENSE.txt' = 'WebView2-LICENSE.txt'
}
if (!(Test-Path -LiteralPath $sdk)) {
    if ($WebViewSdkPackage) { throw "WebView2 SDK package does not exist: $sdk" }
    $sdkUrl = 'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.4370.26/microsoft.web.webview2.1.0.4370.26.nupkg'
    $download = "$sdk.download"
    Invoke-WebRequest -Uri $sdkUrl -OutFile $download
    Move-Item -LiteralPath $download -Destination $sdk
}
$archiveSdk = [IO.Compression.ZipFile]::OpenRead($sdk)
try {
    foreach ($entry in $sdkFiles.Keys) {
        $file = $archiveSdk.GetEntry($entry)
        if ($null -eq $file) { throw "WebView2 SDK is missing $entry" }
        [IO.Compression.ZipFileExtensions]::ExtractToFile($file, (Join-Path $release $sdkFiles[$entry]), $true)
    }
} finally { $archiveSdk.Dispose() }
foreach ($name in @('index.html', 'style.css', 'startup.css', 'app.js')) {
    Copy-Item -LiteralPath (Join-Path $webview "ui\$name") -Destination (Join-Path $assets $name) -Force
}
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'mascot.png') -Destination (Join-Path $assets 'mascot.png') -Force
$framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$sourceFiles = @(
    (Get-ChildItem -LiteralPath $PSScriptRoot -File -Filter '*.cs' | Sort-Object Name).FullName
    (Get-ChildItem -LiteralPath $library -File -Filter '*.cs' -Recurse | Sort-Object FullName).FullName
    (Get-ChildItem -LiteralPath $runtime -File -Filter '*.cs' | Sort-Object FullName).FullName
    (Get-ChildItem -LiteralPath $webview -File -Filter '*.cs' -Recurse | Sort-Object FullName).FullName
)

$sources = [Microsoft.CodeAnalysis.SyntaxTree[]]@(
    foreach ($file in $sourceFiles) {
        [Microsoft.CodeAnalysis.CSharp.CSharpSyntaxTree]::ParseText([IO.File]::ReadAllText($file), $null, $file)
    }
)
$references = [Microsoft.CodeAnalysis.MetadataReference[]]@(
    foreach ($name in @('mscorlib.dll', 'System.dll', 'System.Core.dll', 'System.Drawing.dll', 'System.Windows.Forms.dll', 'System.IO.Compression.dll', 'System.Web.Extensions.dll')) {
        [Microsoft.CodeAnalysis.MetadataReference]::CreateFromFile((Join-Path $framework $name))
    }
    foreach ($name in @('Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll')) {
        [Microsoft.CodeAnalysis.MetadataReference]::CreateFromFile((Join-Path $release $name))
    }
)

$embedded = [Microsoft.CodeAnalysis.ResourceDescription[]]@(
    foreach ($name in @('mascot.png', 'CursorJournal.ps1', 'DesktopCursor.ps1')) {
        $directory = if ($name -eq 'mascot.png') { $PSScriptRoot } else { $runtime }
        $resourcePath = Join-Path $directory $name
        $open = { [IO.File]::OpenRead($resourcePath) }.GetNewClosure()
        [Microsoft.CodeAnalysis.ResourceDescription]::new($name, [Func[IO.Stream]]$open, $true)
    }
)

$options = [Microsoft.CodeAnalysis.CSharp.CSharpCompilationOptions]::new([Microsoft.CodeAnalysis.OutputKind]::WindowsApplication)
$options = $options.WithPlatform([Microsoft.CodeAnalysis.Platform]::X64)
$options = $options.WithOptimizationLevel([Microsoft.CodeAnalysis.OptimizationLevel]::Release).WithDeterministic($true)
$compilation = [Microsoft.CodeAnalysis.CSharp.CSharpCompilation]::Create('CursorStudio-Desktop', $sources, $references, $options)
function Emit-WindowsApplication($Build, $OutputPath, [Microsoft.CodeAnalysis.ResourceDescription[]]$Resources) {
    $manifest = [IO.File]::OpenRead((Join-Path $PSScriptRoot 'CursorStudio.manifest'))
    $icon = [IO.File]::OpenRead((Join-Path $PSScriptRoot 'mascot.ico'))
    try {
        $nativeResources = $Build.CreateDefaultWin32Resources($true, $false, $manifest, $icon)
        try {
            $image = [IO.MemoryStream]::new()
            try {
                $result = $Build.Emit($image, $null, $null, $nativeResources, $Resources)
                if (-not $result.Success) { throw ($result.Diagnostics -join [Environment]::NewLine) }
                [IO.File]::WriteAllBytes($OutputPath, $image.ToArray())
            } finally { $image.Dispose() }
        } finally { $nativeResources.Dispose() }
    } finally { $icon.Dispose(); $manifest.Dispose() }
}

function Sign-ReleaseFile($Path) {
    if (-not $SigningThumbprint) { return }
    $tool = Get-ChildItem -LiteralPath "${env:ProgramFiles(x86)}\Windows Kits\10\bin" -Directory |
        Where-Object Name -Match '^\d+\.\d+\.\d+\.\d+$' |
        Sort-Object { [version]$_.Name } -Descending | ForEach-Object { Join-Path $_.FullName 'x64\signtool.exe' } |
        Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
    if (-not $tool) { throw 'Windows SDK SignTool is required for signed packages.' }
    $args = @('sign', '/sha1', $SigningThumbprint, '/fd', 'SHA256')
    if ($TimestampUrl) {
        if ($TimestampUrl -notmatch '^https://') { throw 'Use an HTTPS timestamp endpoint from the signing provider.' }
        $args += @('/tr', $TimestampUrl, '/td', 'SHA256')
    }
    & $tool @args $Path | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "Signing failed for $Path" }
    & $tool verify /pa /all $Path | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "Signature verification failed for $Path" }
}

$exe = Join-Path $release 'CursorStudio-Desktop.exe'
Emit-WindowsApplication $compilation $exe $embedded
Sign-ReleaseFile $exe
$archive = Join-Path $destination 'CursorStudio-WebView2-v0.5.7-Win11-x64.zip'
Compress-Archive -LiteralPath $release -DestinationPath $archive -Force

$setupSource = Join-Path $repo 'installer\PortableInstaller.cs'
$setupTrees = [Microsoft.CodeAnalysis.SyntaxTree[]]@([Microsoft.CodeAnalysis.CSharp.CSharpSyntaxTree]::ParseText([IO.File]::ReadAllText($setupSource), $null, $setupSource))
$setupBuild = [Microsoft.CodeAnalysis.CSharp.CSharpCompilation]::Create('CursorStudio-Setup', $setupTrees, $references, $options)
$openPayload = { [IO.File]::OpenRead($archive) }.GetNewClosure()
$payload = [Microsoft.CodeAnalysis.ResourceDescription[]]@([Microsoft.CodeAnalysis.ResourceDescription]::new('CursorStudio.Payload.zip', [Func[IO.Stream]]$openPayload, $true))
$installerName = if ($SigningThumbprint) { 'CursorStudio-Setup-v0.5.7-Win11-x64.exe' } else { 'CursorStudio-Setup-v0.5.7-Win11-x64-unsigned.exe' }
$installer = Join-Path $destination $installerName
Emit-WindowsApplication $setupBuild $installer $payload
Sign-ReleaseFile $installer
Get-Item -LiteralPath $exe, $archive, $installer | Select-Object Name, FullName, Length
