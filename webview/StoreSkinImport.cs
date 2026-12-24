using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading.Tasks;

internal sealed partial class WebWindow
{
    private async Task ImportStoreSkin(Dictionary<string, object> input)
    {
        string key = Get(input, "key");
        if (!Guid.TryParseExact(key, "N", out Guid id)) return;
        if (RotationBlocked())
        {
            Post(new { type = "storeImportResult", key, outcome = "error", message = "请先完成正在进行的操作，再重试下载。" });
            return;
        }

        SetBusy(true, "StoreImport");
        try
        {
            if (!input.TryGetValue("files", out object raw) || !(raw is IList list))
                throw new InvalidDataException("商店的指针角色表无效。");
            string[] files = list.Cast<object>().Select(item => item as string).ToArray();
            string zip = Path.Combine(Path.GetDirectoryName(lastSelection), "store-downloads", id.ToString("N") + ".zip");
            var result = await Task.Run(() =>
            {
                ThemeDraft draft = library.ReadStoreArchive(zip, Get(input, "name"), Get(input, "folder"), files, closed.Token);
                StoredTheme existing = library.FindDuplicate(draft);
                if (existing != null) return new { outcome = "existing", theme = existing.Id };
                StoredTheme created = library.Save(draft);
                return new { outcome = "saved", theme = created.Id };
            });
            if (result.outcome == "saved")
            {
                themes = await Task.Run(() => library.List());
                RefreshModel();
            }
            Post(new { type = "storeImportResult", key, result.outcome, result.theme });
        }
        catch (Exception error) when (error is IOException || error is InvalidDataException ||
            error is UnauthorizedAccessException || error is ArgumentException || error is System.ComponentModel.Win32Exception)
        {
            Post(new { type = "storeImportResult", key, outcome = "error", message = error.Message });
        }
        finally { SetBusy(false, null); }
    }
}
