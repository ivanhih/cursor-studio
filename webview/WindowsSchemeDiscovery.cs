using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using Microsoft.Win32;

internal sealed class DiscoveredWindowsScheme
{
    internal string Name;
    internal Dictionary<string, string> Files;
    internal bool IsCurrent;
}

internal static class WindowsSchemeDiscovery
{
    private const string CursorKey = @"Control Panel\Cursors";
    private const string MachineSchemes = @"SOFTWARE\Microsoft\Windows\CurrentVersion\Control Panel\Cursors\Schemes";

    internal static List<DiscoveredWindowsScheme> Scan(IEnumerable<string> defaults, string managedDirectory)
    {
        var user = ReadSchemes(Registry.CurrentUser, CursorKey + @"\Schemes");
        var machine = ReadSchemes(Registry.LocalMachine, MachineSchemes);
        string windows = Environment.GetFolderPath(Environment.SpecialFolder.Windows);
        string stockDirectory = Path.Combine(windows, "Cursors");
        var stock = machine.Where(scheme => IsStockScheme(scheme, stockDirectory)).ToArray();
        var knownFiles = new HashSet<string>(defaults.Concat(stock.SelectMany(scheme => scheme.Files.Values)), StringComparer.OrdinalIgnoreCase);
        return FindCustomSchemes(user.Concat(machine.Except(stock)), ReadCurrent(), knownFiles, managedDirectory);
    }

    private static bool IsStockScheme(DiscoveredWindowsScheme scheme, string stockDirectory)
    {
        return (scheme.Name.StartsWith("Windows ", StringComparison.OrdinalIgnoreCase) || scheme.Name == "Magnified") &&
            scheme.Files.Values.All(file => String.Equals(Path.GetDirectoryName(file), stockDirectory, StringComparison.OrdinalIgnoreCase));
    }

    private static List<DiscoveredWindowsScheme> ReadSchemes(RegistryKey hive, string path)
    {
        var schemes = new List<DiscoveredWindowsScheme>();
        using (var key = hive.OpenSubKey(path))
        {
            if (key == null) return schemes;
            foreach (string name in key.GetValueNames())
            {
                string value = ReadString(key, name);
                if (value == null || value.Length > 64 * 1024) continue;
                var files = new Dictionary<string, string>();
                int index = 0;
                foreach (string slot in Slots(value).Take(CursorRole.All.Length))
                {
                    string file = CursorPath(slot);
                    CursorRole role = CursorRole.All[index++];
                    if (file != null) files.Add(role.Id, file);
                }
                schemes.Add(new DiscoveredWindowsScheme { Name = name, Files = files });
            }
        }
        return schemes;
    }

    private static DiscoveredWindowsScheme ReadCurrent()
    {
        using (var key = Registry.CurrentUser.OpenSubKey(CursorKey))
        {
            if (key == null) return null;
            var current = new DiscoveredWindowsScheme
            {
                Name = ReadString(key, "") ?? "",
                Files = new Dictionary<string, string>()
            };
            foreach (CursorRole role in CursorRole.All)
            {
                string file = CursorPath(ReadString(key, role.Id));
                if (file != null) current.Files.Add(role.Id, file);
            }
            return current;
        }
    }

    private static string ReadString(RegistryKey key, string name)
    {
        return key.GetValue(name, null, RegistryValueOptions.DoNotExpandEnvironmentNames) as string;
    }

    internal static IEnumerable<string> Slots(string value)
    {
        bool quoted = false;
        int start = 0;
        for (int i = 0; i <= value.Length; i++)
        {
            if (i == value.Length || value[i] == ',' && !quoted)
            {
                yield return value.Substring(start, i - start);
                start = i + 1;
            }
            else if (value[i] == '"') quoted = !quoted;
        }
    }

    internal static string CursorPath(string value)
    {
        if (String.IsNullOrWhiteSpace(value)) return null;
        string file = Environment.ExpandEnvironmentVariables(value.Trim().Trim('"'));
        if (file.Length < 4 || file[1] != ':' || file[2] != '\\' && file[2] != '/') return null;
        try
        {
            string extension = Path.GetExtension(file);
            return extension.Equals(".cur", StringComparison.OrdinalIgnoreCase) || extension.Equals(".ani", StringComparison.OrdinalIgnoreCase)
                ? Path.GetFullPath(file) : null;
        }
        catch (Exception error) when (error is ArgumentException || error is NotSupportedException || error is IOException) { return null; }
    }

    internal static List<DiscoveredWindowsScheme> FindCustomSchemes(IEnumerable<DiscoveredWindowsScheme> saved,
        DiscoveredWindowsScheme current, ISet<string> stockFiles, string managedDirectory)
    {
        string managed = Path.GetFullPath(managedDirectory).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
        var result = new List<DiscoveredWindowsScheme>();
        var known = new Dictionary<string, DiscoveredWindowsScheme>(StringComparer.OrdinalIgnoreCase);
        var available = new Dictionary<string, bool>(StringComparer.OrdinalIgnoreCase);
        foreach (DiscoveredWindowsScheme scheme in saved.Concat(new[] { current }))
        {
            if (scheme == null) continue;
            bool isCurrent = scheme == current;
            var files = new Dictionary<string, string>();
            foreach (var pair in scheme.Files)
            {
                if (!available.TryGetValue(pair.Value, out bool exists))
                {
                    exists = File.Exists(pair.Value);
                    available.Add(pair.Value, exists);
                }
                if (exists) files.Add(pair.Key, pair.Value);
            }
            if (!files.Values.Any(file => !stockFiles.Contains(file) && !file.StartsWith(managed, StringComparison.OrdinalIgnoreCase))) continue;
            string key = String.Join("\n", files.OrderBy(pair => pair.Key, StringComparer.Ordinal).Select(pair => pair.Key + "=" + pair.Value));
            if (known.TryGetValue(key, out DiscoveredWindowsScheme existing))
            {
                if (isCurrent) existing.IsCurrent = true;
                continue;
            }
            string name = new String((scheme.Name ?? "").Where(c => !Char.IsControl(c)).Take(100).ToArray()).Trim();
            var selected = new DiscoveredWindowsScheme
            {
                Name = name.Length == 0 ? "当前 Windows 指针方案" : name,
                Files = files,
                IsCurrent = isCurrent
            };
            known.Add(key, selected);
            result.Add(selected);
        }
        return result.OrderByDescending(scheme => scheme.IsCurrent)
            .ThenBy(scheme => scheme.Name, StringComparer.CurrentCultureIgnoreCase).ToList();
    }
}
