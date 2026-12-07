Set-StrictMode -Version Latest

function Save-CursorJson($Path, $Value) {
    $temporary = "$Path.$([guid]::NewGuid()).tmp"
    $bytes = [Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $Value -Depth 12))
    try {
        $stream = [IO.File]::Open($temporary, 'CreateNew', 'Write', 'None')
        try {
            $stream.Write($bytes, 0, $bytes.Length)
            $stream.Flush($true)
        } finally { $stream.Dispose() }
        if ([IO.File]::Exists($Path)) { [IO.File]::Replace($temporary, $Path, [NullString]::Value) }
        else { [IO.File]::Move($temporary, $Path) }
    } finally {
        if ([IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) }
    }
}

function Read-CursorJson($Path) {
    if ([IO.File]::Exists($Path)) { Get-Content -LiteralPath $Path -Encoding UTF8 -Raw | ConvertFrom-Json }
}

function New-CursorValue($Kind, $Data) {
    [pscustomobject]@{ Kind = $Kind; Data = $Data }
}

function Test-CursorValue($First, $Second) {
    $First.Kind -ceq $Second.Kind -and $First.Data -ceq $Second.Data
}

function Get-CursorDifferences($First, $Second, $Fields) {
    foreach ($field in $Fields) {
        if (-not (Test-CursorValue $First.$field $Second.$field)) { $field }
    }
}

function Recover-CursorTransaction($State, $Path, $Fields, $Adapter) {
    $pending = $State.Pending
    if ($null -eq $pending) { return }
    if ($pending.Attempted -eq 0) {
        $State.Pending = $null
        Save-CursorJson $Path $State
        return 'NoWrites'
    }

    $conflicts = @()
    if ($Adapter.ContainsKey('Progress')) { & $Adapter.Progress 94 'recovering' }
    $current = & $Adapter.Read
    for ($index = [int]$pending.Attempted - 1; $index -ge 0; $index--) {
        $field = $pending.Changed[$index]
        $actual = $current.$field
        if (Test-CursorValue $actual $pending.Before.$field) { continue }
        if (-not (Test-CursorValue $actual $pending.After.$field)) {
            $conflicts += $field
            continue
        }
        & $Adapter.Write $field $pending.Before.$field $pending.After.$field
    }

    & $Adapter.Flush
    $actual = & $Adapter.Read
    $differences = @(Get-CursorDifferences $pending.Before $actual $Fields)
    if ($conflicts.Count -gt 0 -or $differences.Count -gt 0) {
        throw "Recovery could not be confirmed. External or unexpected values remain in: $($differences -join ', '). Journal retained: $Path"
    }
    & $Adapter.Reload $pending.Before $pending.After $true
    $remaining = @(Get-CursorDifferences $pending.Before (& $Adapter.Read) $Fields)
    if ($remaining.Count -gt 0) { throw "Recovery read-back failed for: $($remaining -join ', '). Journal retained: $Path" }
    $State.Pending = $null
    Save-CursorJson $Path $State
    return 'Restored'
}

function Invoke-CursorTransaction($State, $Path, $Fields, $Adapter, $Before, $After, $Action) {
    if ($null -ne $State.Pending) { throw 'An interrupted transaction requires Recover first.' }
    $changed = @(Get-CursorDifferences $Before $After $Fields)
    if ($changed.Count -eq 0) {
        if ($Adapter.ContainsKey('RefreshUnchanged')) { & $Adapter.RefreshUnchanged $After }
        return 'Already matches the requested scheme.'
    }
    $pending = [pscustomobject]@{ Before = $Before; After = $After; Changed = $changed; Attempted = 0; Phase = 'prepared' }
    $State.Pending = $pending
    Save-CursorJson $Path $State
    if ($Adapter.ContainsKey('Progress')) { & $Adapter.Progress 18 'prepared' }
    $previousUndo = $State.Undo

    try {
        $drift = @(Get-CursorDifferences $Before (& $Adapter.Read) $Fields)
        if ($drift.Count -gt 0) { throw "Scheme changed before writing: $($drift -join ', ')" }
        for ($index = 0; $index -lt $changed.Count; $index++) {
            $field = $changed[$index]
            $pending.Attempted = $index + 1
            $pending.Phase = 'writing'
            Save-CursorJson $Path $State
            & $Adapter.Write $field $After.$field $Before.$field
            if ($Adapter.ContainsKey('Progress')) { & $Adapter.Progress (20 + [int](55 * ($index + 1) / $changed.Count)) 'writing' }
        }

        & $Adapter.Flush
        if ($Adapter.ContainsKey('Progress')) { & $Adapter.Progress 83 'reload' }
        & $Adapter.Reload $After $Before $false
        $pending.Phase = 'refreshed'
        Save-CursorJson $Path $State
        if ($Adapter.ContainsKey('Progress')) { & $Adapter.Progress 94 'reading' }
        $mismatch = @(Get-CursorDifferences $After (& $Adapter.Read) $Fields)
        if ($mismatch.Count -gt 0) { throw "Read-back mismatch: $($mismatch -join ', ')" }

        $State.Undo = if ($Action -ne 'Undo') { [pscustomobject]@{ Before = $Before; After = $After } }
        $State.Pending = $null
        Save-CursorJson $Path $State
        if ($Adapter.ContainsKey('Progress')) { & $Adapter.Progress 100 'done' }
        return 'Reload succeeded; registry read-back matches. Check the actual Windows cursors separately.'
    } catch {
        $original = $_.Exception.Message
        $State.Undo = $previousUndo
        $State.Pending = $pending
        try { $recovery = Recover-CursorTransaction $State $Path $Fields $Adapter }
        catch { throw "$original. Recovery could not be confirmed. $($_.Exception.Message)" }
        if ($recovery -eq 'NoWrites') { throw "$original. No cursor values were written." }
        throw "$original. Initial snapshot restored and verified."
    }
}
