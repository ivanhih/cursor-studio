using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading.Tasks;

internal sealed partial class WebWindow
{
    private sealed class ImportItem
    {
        internal string Name, Path;
        internal bool Folder;
    }

    private sealed class ImportPicker
    {
        internal readonly string Key = Guid.NewGuid().ToString("N");
        internal string Folder;
        internal ImportItem[] Places = new ImportItem[0];
        internal ImportItem[] Entries = new ImportItem[0];
        internal bool Loading;
    }

    private ImportPicker importPicker;
    private string lastImportFolder;

    private async Task OpenImportPicker()
    {
        if (busy || importPicker != null) return;
        var picker = new ImportPicker();
        importPicker = picker;
        await ReadImportFolder(picker, lastImportFolder, true);
    }

    private static ImportItem[] ImportPlaces()
    {
        var places = new List<ImportItem>();
        string profile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        var paths = new[]
        {
            new ImportItem { Name = "下载", Path = Path.Combine(profile, "Downloads"), Folder = true },
            new ImportItem { Name = "桌面", Path = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), Folder = true },
            new ImportItem { Name = "文档", Path = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), Folder = true },
            new ImportItem { Name = "用户文件夹", Path = profile, Folder = true }
        };
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        places.AddRange(paths.Where(item => Directory.Exists(item.Path) && seen.Add(item.Path)));
        foreach (var drive in DriveInfo.GetDrives())
            if (seen.Add(drive.Name)) places.Add(new ImportItem { Name = drive.Name, Path = drive.Name, Folder = true });
        return places.ToArray();
    }

    private void PostImportPicker(ImportPicker picker, string error = null)
    {
        Post(new
        {
            type = "importPicker",
            key = picker.Key,
            folder = picker.Folder,
            picker.Loading,
            canUp = picker.Folder != null && Path.GetDirectoryName(picker.Folder) != null,
            places = picker.Places.Select((item, index) => new { id = index, name = item.Name }).ToArray(),
            entries = picker.Entries.Select((item, index) => new { id = index + picker.Places.Length, name = item.Name, folder = item.Folder }).ToArray(),
            error
        });
    }

    private async Task ReadImportFolder(ImportPicker picker, string target, bool initial = false)
    {
        picker.Loading = true;
        PostImportPicker(picker);
        string error = null;
        try
        {
            if (initial)
            {
                picker.Places = await Task.Run(ImportPlaces);
                if (!await Task.Run(() => Directory.Exists(target))) target = picker.Places.FirstOrDefault()?.Path;
            }
            if (target != null)
            {
                target = Path.GetFullPath(target);
                var entries = await Task.Run(() => new DirectoryInfo(target).EnumerateFileSystemInfos()
                    .Where(item => (item.Attributes & FileAttributes.Hidden) == 0)
                    .Select(item => new ImportItem { Name = item.Name, Path = item.FullName, Folder = (item.Attributes & FileAttributes.Directory) != 0 })
                    .Where(item => item.Folder || Path.GetExtension(item.Name).Equals(".zip", StringComparison.OrdinalIgnoreCase))
                    .OrderByDescending(item => item.Folder).ThenBy(item => item.Name, StringComparer.CurrentCultureIgnoreCase).ToArray());
                if (importPicker != picker) return;
                picker.Entries = entries;
                picker.Folder = target;
            }
        }
        catch (Exception failure) when (failure is IOException || failure is UnauthorizedAccessException || failure is ArgumentException)
        {
            error = "无法打开这个文件夹。请选择其他位置。";
        }
        finally
        {
            picker.Loading = false;
            if (importPicker == picker) PostImportPicker(picker, error);
        }
    }

    private static ImportItem GetImportItem(ImportPicker picker, int index)
    {
        if (index < 0) return null;
        if (index < picker.Places.Length) return picker.Places[index];
        index -= picker.Places.Length;
        return index < picker.Entries.Length ? picker.Entries[index] : null;
    }

    private async Task BrowseImportPicker(Dictionary<string, object> input)
    {
        var picker = importPicker;
        if (picker == null || picker.Loading || picker.Key != Get(input, "key")) return;
        string target = null;
        if (input.TryGetValue("up", out object up) && up is bool && (bool)up && picker.Folder != null)
            target = Path.GetDirectoryName(picker.Folder);
        else if (input.TryGetValue("item", out object item) && item is int)
        {
            var selectedItem = GetImportItem(picker, (int)item);
            if (selectedItem?.Folder == true) target = selectedItem.Path;
        }
        if (target != null) await ReadImportFolder(picker, target);
    }

    private void CloseImportPicker(Dictionary<string, object> input)
    {
        string key = Get(input, "key");
        if (key == null || key == importPicker?.Key) importPicker = null;
    }

    private static string SelectedImportPath(ImportPicker picker, int index)
    {
        if (index == -1) return Directory.Exists(picker.Folder) ? picker.Folder : null;
        if (index < picker.Places.Length) return null;
        var item = GetImportItem(picker, index);
        if (item == null) return null;
        if (item.Folder) return Directory.Exists(item.Path) ? item.Path : null;
        return Path.GetExtension(item.Path).Equals(".zip", StringComparison.OrdinalIgnoreCase) && File.Exists(item.Path) ? item.Path : null;
    }

    private async Task SubmitImportPicker(Dictionary<string, object> input)
    {
        var picker = importPicker;
        if (busy || picker == null || picker.Loading || picker.Key != Get(input, "key") ||
            !input.TryGetValue("items", out object items) || !(items is IList choices) || choices.Count == 0 || choices.Count > 512)
            return;
        int[] indexes = choices.Cast<object>().OfType<int>().Distinct().ToArray();
        if (indexes.Length != choices.Count || (indexes.Length > 1 && indexes.Contains(-1))) return;
        string[] paths = indexes.Select(index => SelectedImportPath(picker, index)).ToArray();
        if (paths.Any(path => path == null))
        {
            PostImportPicker(picker, "所选项目已移动或无法访问。");
            return;
        }
        lastImportFolder = picker.Folder;
        importPicker = null;
        Post(new { type = "importPickerClosed", key = picker.Key });
        await Import(paths);
    }
}
