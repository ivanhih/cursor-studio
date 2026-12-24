#Requires -Version 7.4
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$output = [IO.Directory]::CreateDirectory((Join-Path $repo 'dist\native')).FullName
$framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$references = [Microsoft.CodeAnalysis.MetadataReference[]]@(
    foreach ($name in @('mscorlib.dll', 'System.dll', 'System.Core.dll', 'System.Drawing.dll', 'System.Windows.Forms.dll', 'System.IO.Compression.dll', 'System.Web.Extensions.dll')) {
        [Microsoft.CodeAnalysis.MetadataReference]::CreateFromFile((Join-Path $framework $name))
    }
)
$embedded = [Microsoft.CodeAnalysis.ResourceDescription[]]@(
    foreach ($name in @('CursorJournal.ps1', 'DesktopCursor.ps1')) {
        $resourcePath = Join-Path $repo "runtime\$name"
        $open = { [IO.File]::OpenRead($resourcePath) }.GetNewClosure()
        [Microsoft.CodeAnalysis.ResourceDescription]::new($name, [Func[IO.Stream]]$open, $true)
    }
)

function Build-Executable($Name, $Kind, [string[]]$Sources, [Microsoft.CodeAnalysis.ResourceDescription[]]$Resources) {
    $trees = [Microsoft.CodeAnalysis.SyntaxTree[]]@(
        foreach ($source in $Sources) {
            [Microsoft.CodeAnalysis.CSharp.CSharpSyntaxTree]::ParseText([IO.File]::ReadAllText($source), $null, $source)
        }
    )
    $options = [Microsoft.CodeAnalysis.CSharp.CSharpCompilationOptions]::new($Kind)
    $options = $options.WithPlatform([Microsoft.CodeAnalysis.Platform]::X64)
    $options = $options.WithOptimizationLevel([Microsoft.CodeAnalysis.OptimizationLevel]::Release).WithDeterministic($true)
    $build = [Microsoft.CodeAnalysis.CSharp.CSharpCompilation]::Create($Name, $trees, $references, $options)
    $manifest = [IO.File]::OpenRead((Join-Path $PSScriptRoot 'CursorStudio.manifest'))
    $icon = [IO.File]::OpenRead((Join-Path $PSScriptRoot 'mascot.ico'))
    $binary = [IO.MemoryStream]::new()
    try {
        $native = $build.CreateDefaultWin32Resources($true, $false, $manifest, $icon)
        try {
            $result = $build.Emit($binary, $null, $null, $native, $Resources)
            if (!$result.Success) { throw ($result.Diagnostics -join [Environment]::NewLine) }
            [IO.File]::WriteAllBytes((Join-Path $output "$Name.exe"), $binary.ToArray())
        } finally { $native.Dispose() }
    } finally { $binary.Dispose(); $manifest.Dispose(); $icon.Dispose() }
}

$backend = @(
    (Join-Path $PSScriptRoot 'Program.cs')
    (Get-ChildItem -LiteralPath (Join-Path $repo 'library'),(Join-Path $repo 'runtime'),(Join-Path $repo 'webview') -File -Filter '*.cs' | Where-Object { $_.Name -ne 'AppWatch.cs' } | Sort-Object Name).FullName
)
Build-Executable 'CursorStudio.Backend' ([Microsoft.CodeAnalysis.OutputKind]::ConsoleApplication) $backend $embedded
Build-Executable 'CursorStudio.Update' ([Microsoft.CodeAnalysis.OutputKind]::WindowsApplication) @((Join-Path $repo 'installer\DesktopUpdate.cs')) $null
