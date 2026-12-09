using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text;
using System.Threading.Tasks;

internal sealed class WindowsCursorResult
{
    public readonly int ExitCode;
    public readonly string Output;
    public readonly string Diagnostics;
    public string ErrorMessage { get { return Diagnostics.Length > 0 ? Diagnostics : Output; } }

    public WindowsCursorResult(int exitCode, string output, string diagnostics)
    {
        ExitCode = exitCode;
        Output = output;
        Diagnostics = diagnostics;
    }
}

internal static class WindowsCursorBackend
{
    private const string Bootstrap = @"
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
try {
    $launcherAssembly = [Reflection.Assembly]::LoadFrom($env:CURSOR_STUDIO_LAUNCHER)
    function Read-CursorScript($Name) {
        $reader = [IO.StreamReader]::new($launcherAssembly.GetManifestResourceStream($Name))
        try { [scriptblock]::Create($reader.ReadToEnd()) }
        finally { $reader.Dispose() }
    }
    . (Read-CursorScript 'CursorJournal.ps1')
    & (Read-CursorScript 'DesktopCursor.ps1') -Command $env:CURSOR_STUDIO_COMMAND -ThemeManifest $env:CURSOR_STUDIO_THEME -PointerSize ([int]$env:CURSOR_STUDIO_SIZE) -ShowProgress:($env:CURSOR_STUDIO_PROGRESS -eq '1')
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
";

    public static WindowsCursorResult Run(string command, string themeManifest = null,
        int pointerSize = 0, Action<int, string> progress = null)
    {
        string powershell = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
        var start = new ProcessStartInfo(powershell)
        {
            Arguments = "-NoProfile -NonInteractive -STA -EncodedCommand " +
                Convert.ToBase64String(Encoding.Unicode.GetBytes(Bootstrap)),
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8
        };
        start.EnvironmentVariables["CURSOR_STUDIO_LAUNCHER"] = Assembly.GetExecutingAssembly().Location;
        start.EnvironmentVariables["CURSOR_STUDIO_COMMAND"] = command;
        start.EnvironmentVariables["CURSOR_STUDIO_THEME"] = themeManifest ?? "";
        start.EnvironmentVariables["CURSOR_STUDIO_SIZE"] = pointerSize > 0 ? pointerSize.ToString(System.Globalization.CultureInfo.InvariantCulture) : "";
        start.EnvironmentVariables["CURSOR_STUDIO_PROGRESS"] = progress == null ? "0" : "1";

        using (Process process = Process.Start(start))
        {
            Task<string> errors = process.StandardError.ReadToEndAsync();
            var output = new StringBuilder();
            for (string line = process.StandardOutput.ReadLine(); line != null; line = process.StandardOutput.ReadLine())
            {
                if (progress != null && line.StartsWith("@CURSOR_PROGRESS ", StringComparison.Ordinal))
                {
                    string[] fields = line.Split(new[] { ' ' }, 3);
                    int percent;
                    if (fields.Length == 3 && Int32.TryParse(fields[1], out percent)) progress(percent, fields[2]);
                }
                else output.AppendLine(line);
            }
            process.WaitForExit();
            return new WindowsCursorResult(process.ExitCode, output.ToString().Trim(), errors.GetAwaiter().GetResult().Trim());
        }
    }
}
