#Requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [ValidateSet('DesktopStatus', 'Apply', 'Undo', 'Recover', 'Reset')]
    [string] $Command,
    [string] $ThemeManifest,
    [ValidateRange(0, 15)] [int] $PointerSize = 0,
    [switch] $ShowProgress
)

$ErrorActionPreference = 'Stop'

$roles = @('Arrow', 'Help', 'AppStarting', 'Wait', 'Crosshair', 'IBeam', 'NWPen', 'No',
    'SizeNS', 'SizeWE', 'SizeNWSE', 'SizeNESW', 'SizeAll', 'UpArrow', 'Hand', 'Pin', 'Person')
$fields = $roles + @('SchemeName', 'SchemeSource', 'CursorBaseSize', 'AccessibilityCursorSize')
$cursorKey = 'Control Panel\Cursors'
$accessKey = 'Software\Microsoft\Accessibility'
$local = [Environment]::GetFolderPath('LocalApplicationData')
$stateDirectory = Join-Path $local 'CursorStudio\windows'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$userSid = $identity.User.Value
$build = (Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion').CurrentBuild
$sessionStamp = "$env:COMPUTERNAME/$userSid/$build"

function Get-ValueName($Field) {
    switch ($Field) {
        SchemeName { '' }
        SchemeSource { 'Scheme Source' }
        AccessibilityCursorSize { 'CursorSize' }
        default { $Field }
    }
}

function Read-CursorValue($Key, $Name) {
    if ($null -eq $Key -or $Name -notin $Key.GetValueNames()) { return New-CursorValue 'Missing' $null }
    New-CursorValue ($Key.GetValueKind($Name).ToString()) ($Key.GetValue($Name, $null, 'DoNotExpandEnvironmentNames'))
}

function Read-WindowsScheme {
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($cursorKey)
    if ($null -eq $key) { throw 'Current-user cursor settings are unavailable.' }
    try {
        $snapshot = [ordered]@{}
        foreach ($field in $fields) {
            if ($field -eq 'AccessibilityCursorSize') {
                $access = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($accessKey)
                try { $snapshot[$field] = Read-CursorValue $access 'CursorSize' }
                finally { if ($null -ne $access) { $access.Dispose() } }
            } else { $snapshot[$field] = Read-CursorValue $key (Get-ValueName $field) }
        }
        [pscustomobject]$snapshot
    } finally { $key.Dispose() }
}

function Get-DesktopPointerSize($Current) {
    $base = $Current.CursorBaseSize
    $access = $Current.AccessibilityCursorSize
    if ($base.Kind -eq 'DWord' -and $base.Data -ge 32 -and $base.Data -le 256) {
        return [int][Math]::Round(($base.Data - 32) / 16.0, [MidpointRounding]::AwayFromZero) + 1
    }
    if ($access.Kind -eq 'DWord' -and $access.Data -ge 1 -and $access.Data -le 15) { return [int]$access.Data }
    1
}

function Publish-CursorProgress($Percent, $Stage) {
    if ($ShowProgress) { [Console]::WriteLine("@CURSOR_PROGRESS $Percent $Stage") }
}

function Read-DesktopTargetScheme {
    param($Current, [string]$Manifest = $ThemeManifest, [switch]$DefaultOnly, [switch]$DoNotHash)
    $library = Join-Path $local 'CursorStudio\library'
    if (-not $DefaultOnly) {
        $manifest = [IO.Path]::GetFullPath($Manifest)
        $folder = [IO.Path]::GetDirectoryName($manifest)
        if ([IO.Path]::GetFileName($manifest) -cne 'theme.json' -or
            [IO.Path]::GetDirectoryName($folder) -ine $library -or [IO.Path]::GetFileName($folder) -cnotmatch '^[0-9a-f]{32}$') {
            throw '请选择由 Cursor Studio 管理的皮肤。'
        }
        foreach ($entry in @($library, $folder, $manifest)) {
            if (([IO.File]::GetAttributes($entry) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw '皮肤库路径包含文件链接。' }
        }
        if ([IO.FileInfo]::new($manifest).Length -gt 512KB) { throw '皮肤清单过大。' }
        $theme = Read-CursorJson $manifest
        if ($null -eq $theme -or $theme.Id -cne [IO.Path]::GetFileName($folder)) { throw '皮肤清单无效。' }
    }

    $themeFile = Join-Path ([Environment]::GetFolderPath('Windows')) 'Resources\Themes\aero.theme'
    $section = $false
    $defaults = @{}
    foreach ($raw in [IO.File]::ReadLines($themeFile)) {
        $line = $raw.Trim()
        if ($line.StartsWith('[')) { $section = $line -ieq '[Control Panel\Cursors]' }
        elseif ($section -and $line -match '^([^=]+)=(.*)$') { $defaults[$Matches[1].Trim()] = $Matches[2].Trim() }
    }

    $verified = @{}
    $plan = [ordered]@{}
    foreach ($role in $roles) {
        $mapped = if (-not $DefaultOnly) { $theme.Roles.PSObject.Properties[$role] }
        if ($null -ne $mapped) {
            if ($mapped.Value -isnot [string] -or $mapped.Value -cnotmatch '^[a-f0-9]{64}\.(cur|ani)$') { throw "无效的光标文件名：$role" }
            $asset = Join-Path $folder $mapped.Value
            if (([IO.File]::GetAttributes($asset) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw "光标是文件链接：$role" }
            if ([IO.FileInfo]::new($asset).Length -gt 8MB) { throw "光标文件过大：$role" }
            if (-not $DoNotHash -and -not $verified.ContainsKey($asset)) {
                $sha = [Security.Cryptography.SHA256]::Create()
                try {
                    $stream = [IO.File]::OpenRead($asset)
                    try { $hash = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') }
                    finally { $stream.Dispose() }
                } finally { $sha.Dispose() }
                if ($hash -ine [IO.Path]::GetFileNameWithoutExtension($asset)) { throw "光标文件已修改：$role" }
                $verified[$asset] = $true
            }
            $plan[$role] = New-CursorValue 'String' $asset
        } elseif ($defaults.ContainsKey($role)) {
            $default = $defaults[$role]
            $kind = if ($default.Contains('%')) { 'ExpandString' } else { 'String' }
            $plan[$role] = New-CursorValue $kind $default
        } elseif ($role -in @('Pin', 'Person')) {
            $inbox = '%SystemRoot%\Cursors\aero_' + $role.ToLowerInvariant() + '.cur'
            $plan[$role] = if ([IO.File]::Exists([Environment]::ExpandEnvironmentVariables($inbox))) {
                New-CursorValue 'ExpandString' $inbox
            } else { $Current.$role }
        } else { throw "无法从本机 Windows 默认主题确定 $role。" }
    }
    $plan.SchemeName = New-CursorValue 'String' ''
    $plan.SchemeSource = New-CursorValue 'DWord' 0
    $plan.CursorBaseSize = $Current.CursorBaseSize
    $plan.AccessibilityCursorSize = $Current.AccessibilityCursorSize
    if (-not $DefaultOnly -and $PointerSize -gt 0) {
        $plan.CursorBaseSize = New-CursorValue 'DWord' (32 + 16 * ($PointerSize - 1))
        $plan.AccessibilityCursorSize = New-CursorValue 'DWord' $PointerSize
    }
    [pscustomobject]$plan
}

function Get-ExternalCursorAssets($Snapshot) {
    $assets = [ordered]@{}
    foreach ($role in $roles) {
        $value = $Snapshot.$role
        if ($value.Kind -in @('String', 'ExpandString') -and $value.Data -is [string]) {
            $path = [Environment]::ExpandEnvironmentVariables($value.Data.Trim().Trim('"'))
            if ($path -match '^[a-zA-Z]:[\\/]' -and [IO.Path]::GetExtension($path) -in @('.cur', '.ani')) {
                $assets[$role] = $path
            }
        }
    }
    $assets
}

function Get-DesktopStatus {
    $current = Read-WindowsScheme
    $size = Get-DesktopPointerSize $current
    $live = [CursorStudioNative]::TryGetLiveBaseSize()
    if ($live -ge 32 -and $live -le 256) { $size = [int][Math]::Round(($live - 32) / 16.0, [MidpointRounding]::AwayFromZero) + 1 }
    $desktopState = Read-CursorJson (Join-Path $stateDirectory 'journal.json')
    $validJournal = $null -ne $desktopState -and $desktopState.Session -ceq $sessionStamp
    if ($validJournal -and $null -ne $desktopState.Pending) { return [pscustomobject]@{ Kind = 'Interrupted'; ThemeId = ''; FamilyId = ''; Name = ''; PointerSize = $size } }

    $library = Join-Path $local 'CursorStudio\library'
    $pattern = '^' + [Regex]::Escape($library) + '\\([0-9a-f]{32})\\[0-9a-f]{64}\.(cur|ani)$'
    $ids = @($roles | ForEach-Object { if ($current.$_.Data -is [string] -and $current.$_.Data -match $pattern) { $Matches[1] } } | Select-Object -Unique)
    if ($ids.Count -eq 1) {
        $manifest = Join-Path (Join-Path $library $ids[0]) 'theme.json'
        try {
            $expected = Read-DesktopTargetScheme $current -Manifest $manifest -DoNotHash
            $legacyMatch = $false
            if ($validJournal -and $null -ne $desktopState.Undo) {
                $recorded = $desktopState.Undo.After
                $recordedFields = @($fields | Where-Object { $null -ne $recorded.PSObject.Properties[$_] })
                $legacyMatch = @(Get-CursorDifferences $recorded $current $recordedFields).Count -eq 0
            }
            if ($legacyMatch -or @(Get-CursorDifferences $expected $current $fields).Count -eq 0) {
                $theme = Read-CursorJson $manifest
                $family = if ($null -ne $theme.PSObject.Properties['FamilyId'] -and $theme.FamilyId) { $theme.FamilyId } else { $ids[0] }
                return [pscustomobject]@{
                    Kind = 'Applied'; ThemeId = $ids[0]; FamilyId = $family; Name = $theme.Name
                    PointerSize = $size; Assets = Get-ExternalCursorAssets $current
                }
            }
        } catch { }
    }
    $standard = Read-DesktopTargetScheme $current -DefaultOnly
    if (@(Get-CursorDifferences $standard $current $roles).Count -eq 0) {
        return [pscustomobject]@{ Kind = 'Default'; ThemeId = ''; FamilyId = ''; Name = ''; PointerSize = $size }
    }
    $label = if ($ids.Count -gt 0 -or ($validJournal -and $null -ne $desktopState.Undo)) { 'Changed' } else { 'External' }
    $name = if ($current.SchemeName.Data -is [string]) { $current.SchemeName.Data.Trim() } else { '' }
    [pscustomobject]@{ Kind = $label; ThemeId = ''; FamilyId = ''; Name = $name; PointerSize = $size; Assets = Get-ExternalCursorAssets $current }
}

function Assert-SchemeAssets {
    param($Snapshot, [switch]$PathsOnly)
    $seen = @{}
    foreach ($role in $roles) {
        $value = $Snapshot.$role
        if ($value.Kind -eq 'Missing') { continue }
        if ($value.Kind -notin @('String', 'ExpandString') -or $value.Data -isnot [string]) {
            throw "Unsupported registry value kind for $role."
        }
        if ($value.Data.Length -eq 0) { continue }
        $path = if ($value.Kind -eq 'ExpandString') { [Environment]::ExpandEnvironmentVariables($value.Data) }
                else { $value.Data }
        if ($path -notmatch '^[a-zA-Z]:[\\/]' -or -not [IO.File]::Exists($path) -or
            [IO.Path]::GetExtension($path) -notin @('.cur', '.ani')) {
            throw "Cannot verify a local CUR/ANI dependency for ${role}: $path"
        }
        if (-not $PathsOnly -and -not $seen.ContainsKey($path)) {
            $null = [CursorStudioNative]::ValidateFile($path)
            $seen[$path] = $true
        }
    }
    foreach ($metadata in @('SchemeName', 'SchemeSource')) {
        if ($Snapshot.$metadata.Kind -notin @('Missing', 'String', 'ExpandString', 'DWord')) {
            throw "Unsupported registry value kind for $metadata."
        }
    }
}

function Write-WindowsCursorValue($Field, $Value, $Expected) {
    $location = if ($Field -eq 'AccessibilityCursorSize') { $accessKey } else { $cursorKey }
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($location, $true)
    if ($null -eq $key -and $Field -eq 'AccessibilityCursorSize' -and $Expected.Kind -eq 'Missing') {
        if ($Value.Kind -eq 'Missing') { return }
        $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($location)
    }
    if ($null -eq $key) { throw 'Current-user cursor settings are not writable.' }
    try {
        $name = Get-ValueName $Field
        if (-not (Test-CursorValue (Read-CursorValue $key $name) $Expected)) {
            throw "External modification detected at $Field."
        }
        switch ($Value.Kind) {
            Missing { $key.DeleteValue($name, $false) }
            DWord { $key.SetValue($name, [int]$Value.Data, 'DWord') }
            String { $key.SetValue($name, [string]$Value.Data, 'String') }
            ExpandString { $key.SetValue($name, [string]$Value.Data, 'ExpandString') }
            default { throw "Unsupported write kind for $Field." }
        }
    } finally { $key.Dispose() }
}

if ($Command -eq 'DesktopStatus') {
    try { Get-DesktopStatus | ConvertTo-Json -Depth 4 -Compress }
    finally { $identity.Dispose() }
    return
}

$supported = [int]$build -ge 22000 -and [Environment]::Is64BitOperatingSystem -and $env:PROCESSOR_ARCHITECTURE -eq 'AMD64'
if (-not $supported) { throw '请在 Windows 11 x64 的普通桌面上直接运行软件。' }

$mutex = [Threading.Mutex]::new($false, "Global\CursorStudio.M0.$userSid")
$locked = $false
try {
    try { $locked = $mutex.WaitOne(0) }
    catch [Threading.AbandonedMutexException] { $locked = $true }
    if (-not $locked) { throw 'Another Cursor Studio operation is running for this Windows user.' }

    $null = [IO.Directory]::CreateDirectory($stateDirectory)
    $journal = Join-Path $stateDirectory 'journal.json'
    $state = Read-CursorJson $journal
    if ($null -eq $state) { $state = [pscustomobject]@{ Version = 1; Session = $sessionStamp; Pending = $null; Undo = $null } }
    if ($state.Version -ne 1 -or $state.Session -cne $sessionStamp) { throw 'Journal belongs to a different Windows session. Preserve it for inspection.' }
    $currentSize = Read-WindowsScheme
    foreach ($entry in @($state.Pending, $state.Undo)) {
        if ($null -eq $entry) { continue }
        foreach ($snapshot in @($entry.Before, $entry.After)) {
            foreach ($sizeField in @('CursorBaseSize', 'AccessibilityCursorSize')) {
                if ($null -eq $snapshot.PSObject.Properties[$sizeField]) {
                    $snapshot | Add-Member -NotePropertyName $sizeField -NotePropertyValue $currentSize.$sizeField
                }
            }
        }
    }

    $adapter = @{
        Read = { Read-WindowsScheme }
        Write = { param($field, $value, $expected) Write-WindowsCursorValue $field $value $expected }
        Flush = {
            $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($cursorKey, $true)
            if ($null -eq $key) { throw 'Cannot flush current-user cursor settings.' }
            try { $key.Flush() } finally { $key.Dispose() }
            $access = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($accessKey, $true)
            if ($null -ne $access) { try { $access.Flush() } finally { $access.Dispose() } }
        }
        Reload = {
            param($target, $previous, $restoring)
            [CursorStudioNative]::Reload()
            if ($PointerSize -gt 0 -or -not (Test-CursorValue $target.CursorBaseSize $previous.CursorBaseSize) -or
                -not (Test-CursorValue $target.AccessibilityCursorSize $previous.AccessibilityCursorSize)) {
                $pixels = 32 + 16 * ((Get-DesktopPointerSize $target) - 1)
                $liveSnapshot = $target.PSObject.Properties['LiveBaseSize']
                if ($restoring -and $null -ne $liveSnapshot -and $liveSnapshot.Value -ge 32 -and $liveSnapshot.Value -le 256) {
                    $pixels = [int]$liveSnapshot.Value
                }
                [CursorStudioNative]::SetLiveBaseSize($pixels)
            }
        }
        RefreshUnchanged = {
            param($target)
            if ($PointerSize -gt 0) {
                & $adapter.Reload $target $target $false
            }
        }
        Progress = { param($percent, $stage) Publish-CursorProgress $percent $stage }
    }
    if ($null -ne $state.Pending -and $Command -ne 'Recover') { throw 'An interrupted transaction requires Recover first.' }

    switch ($Command) {
        Apply {
            Publish-CursorProgress 8 'preflight'
            $before = Read-WindowsScheme
            if ($PointerSize -gt 0) { $before | Add-Member -NotePropertyName 'LiveBaseSize' -NotePropertyValue ([CursorStudioNative]::TryGetLiveBaseSize()) }
            $plan = Read-DesktopTargetScheme $before
            Assert-SchemeAssets $before -PathsOnly
            Assert-SchemeAssets $plan -PathsOnly
            Invoke-CursorTransaction $state $journal $fields $adapter $before $plan 'Apply'
        }
        Undo {
            if ($null -eq $state.Undo) { throw 'There is no recorded application to undo.' }
            $before = Read-WindowsScheme
            $drift = @(Get-CursorDifferences $state.Undo.After $before $fields)
            if ($drift.Count -gt 0) { throw "External scheme changes detected: $($drift -join ', '). Undo skipped." }
            Assert-SchemeAssets $state.Undo.Before
            Invoke-CursorTransaction $state $journal $fields $adapter $before $state.Undo.Before 'Undo'
        }
        Reset {
            $before = Read-WindowsScheme
            $plan = Read-DesktopTargetScheme $before -DefaultOnly
            Assert-SchemeAssets $before
            Assert-SchemeAssets $plan
            Invoke-CursorTransaction $state $journal $fields $adapter $before $plan 'Reset'
        }
        Recover {
            if ($null -eq $state.Pending) { 'No interrupted transaction.'; return }
            Assert-SchemeAssets $state.Pending.Before
            $recovery = Recover-CursorTransaction $state $journal $fields $adapter
            if ($recovery -eq 'NoWrites') { 'Interrupted before writing. Journal cleared.' }
            else { 'Initial snapshot restored and verified.' }
        }
    }
} finally {
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
    $identity.Dispose()
}
