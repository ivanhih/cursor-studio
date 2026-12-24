using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;

internal sealed partial class WebWindow
{
    private sealed class WindowsScheme
    {
        internal readonly string Id = "windows-" + Guid.NewGuid().ToString("N");
        internal readonly string Name;
        internal readonly Dictionary<string, string> Registered;
        internal readonly Dictionary<string, string> Available;

        internal WindowsScheme(string name, Dictionary<string, string> registered, Dictionary<string, string> available)
        {
            Name = name;
            Registered = registered;
            Available = available;
        }
    }

    private WindowsScheme windowsScheme;

    private void ReadCurrentWindowsScheme(Dictionary<string, object> state, string kind)
    {
        if (state == null || (kind != "External" && kind != "Changed" && kind != "Applied"))
        {
            windowsScheme = null;
            return;
        }
        string name = Get(state, "Name");
        if (String.IsNullOrWhiteSpace(name)) name = "外部指针方案";
        var registered = new Dictionary<string, string>(StringComparer.Ordinal);
        var available = new Dictionary<string, string>(StringComparer.Ordinal);
        if (state.TryGetValue("Assets", out object raw) && raw is Dictionary<string, object> assets)
        {
            foreach (CursorRole role in CursorRole.All)
            {
                string file = Get(assets, role.Id);
                if (String.IsNullOrWhiteSpace(file)) continue;
                registered.Add(role.Id, file);
                if (File.Exists(file)) available.Add(role.Id, file);
            }
        }
        if (windowsScheme != null && windowsScheme.Name == name &&
            windowsScheme.Registered.SequenceEqual(registered) && windowsScheme.Available.SequenceEqual(available)) return;
        windowsScheme = new WindowsScheme(name, registered, available);
    }

    private string CurrentWindowsArtwork(string themeId, string role)
    {
        var scheme = windowsScheme;
        if (scheme == null || scheme.Id != themeId || role == null) return null;
        if (scheme.Available.TryGetValue(role, out string file)) return file;
        return defaults.TryGetValue(role, out string fallback) ? fallback : null;
    }

    private void PublishSystemStatus()
    {
        var scheme = windowsScheme;
        object currentWindows = scheme == null ? null : new
        {
            id = scheme.Id,
            name = scheme.Name,
            roles = CursorRole.All.Select(role =>
            {
                string file = CurrentWindowsArtwork(scheme.Id, role.Id);
                bool assigned = scheme.Available.ContainsKey(role.Id);
                bool missing = !assigned && scheme.Registered.ContainsKey(role.Id);
                return new
                {
                    id = role.Id,
                    title = role.Label,
                    source = assigned ? "当前方案" : missing ? "原指针文件缺失" : "Windows 默认",
                    preview = file != null,
                    animated = file != null && file.EndsWith(".ani", StringComparison.OrdinalIgnoreCase)
                };
            }).ToArray()
        };
        Post(new { type = "status", active, family, system, size, currentWindows });
    }
}
