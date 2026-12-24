using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading.Tasks;

internal sealed partial class WebWindow
{
    private sealed class WindowsImportChoices
    {
        internal readonly string Key = Guid.NewGuid().ToString("N");
        internal readonly List<DiscoveredWindowsScheme> Schemes;

        internal WindowsImportChoices(List<DiscoveredWindowsScheme> schemes) { Schemes = schemes; }
    }

    private bool scanningWindows;
    private WindowsImportChoices windowsImport;

    private async Task ScanWindowsSchemes()
    {
        if (busy || scanningWindows)
        {
            Post(new { type = "windowsScan", error = "正在处理其他操作，请稍后再试。" });
            return;
        }
        scanningWindows = true;
        windowsImport = null;
        try
        {
            var schemes = await Task.Run(() => WindowsSchemeDiscovery.Scan(defaults.Values, DesktopLibrary.LocalRoot));
            if (schemes.Count > 0) windowsImport = new WindowsImportChoices(schemes);
            Post(new
            {
                type = "windowsScan",
                key = windowsImport?.Key,
                schemes = schemes.Select((scheme, id) => new
                {
                    id, name = scheme.Name, current = scheme.IsCurrent, count = scheme.Files.Count
                }).ToArray()
            });
        }
        catch (Exception error) when (error is IOException || error is UnauthorizedAccessException || error is System.Security.SecurityException)
        {
            Post(new { type = "windowsScan", error = "无法读取 Windows 的指针方案记录。" });
        }
        finally { scanningWindows = false; }
    }

    private void DismissWindowsScan(string key)
    {
        if (windowsImport != null && windowsImport.Key == key) windowsImport = null;
    }

    private async Task ImportWindowsSchemes(Dictionary<string, object> input)
    {
        var choices = windowsImport;
        if (choices == null || choices.Key != Get(input, "key") ||
            !input.TryGetValue("ids", out object value) || !(value is IList items) || items.Count == 0 ||
            items.Cast<object>().Any(item => !(item is int number) || number < 0 || number >= choices.Schemes.Count)) return;
        windowsImport = null;
        if (busy)
        {
            Notice("请完成当前操作，再扫描并导入 Windows 指针方案。", "error");
            return;
        }

        SetBusy(true, "WindowsImport");
        try
        {
            int[] selectedIds = items.Cast<int>().Distinct().ToArray();
            var result = await Task.Run(() =>
            {
                int imported = 0, existing = 0, failed = 0, incomplete = 0;
                foreach (int id in selectedIds)
                {
                    closed.Token.ThrowIfCancellationRequested();
                    var scheme = choices.Schemes[id];
                    try
                    {
                        ThemeDraft draft = library.ReadRegisteredScheme(scheme.Name, scheme.Files, closed.Token);
                        if (library.FindDuplicate(draft) != null) { existing++; continue; }
                        StoredTheme stored = library.Save(draft);
                        imported++;
                        if (stored.Roles.Count < scheme.Files.Count) incomplete++;
                    }
                    catch (Exception error) when (error is IOException || error is InvalidDataException ||
                        error is UnauthorizedAccessException || error is System.ComponentModel.Win32Exception)
                    { failed++; }
                }
                return new { imported, existing, failed, incomplete, themes = library.List() };
            });
            themes = result.themes;
            RefreshModel();
            var messages = new List<string>();
            if (result.imported > 0) messages.Add("已导入 " + result.imported + " 套 Windows 指针方案。");
            if (result.existing > 0) messages.Add(result.existing + " 套已在皮肤库中。");
            if (result.incomplete > 0) messages.Add(result.incomplete + " 套有个别文件不可用，相应角色将使用默认指针。");
            if (result.failed > 0) messages.Add(result.failed + " 套无法导入。");
            Notice(String.Join(" ", messages), result.failed > 0 ? "error" : "");
        }
        finally { SetBusy(false, null); }
    }
}
