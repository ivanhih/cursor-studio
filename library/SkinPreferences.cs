using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Web.Script.Serialization;

internal sealed class SkinPreference
{
    public bool Favorite { get; set; }
    public bool InPool { get; set; }
    public int Size { get; set; }
    public string[] Tags { get; set; } = new string[0];

    internal static string[] ParseTags(string text)
    {
        if (text.Any(Char.IsControl)) throw new InvalidDataException("标签中不能包含控制字符。");
        string[] tags = text.Split(',', '，', '、').Select(tag => tag.Trim())
            .Where(tag => tag.Length > 0).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        if (tags.Length > 8 || tags.Any(tag => tag.Length > 16))
            throw new InvalidDataException("每套最多 8 个标签，每个最多 16 个字符，请移除控制字符。");
        return tags;
    }
}

internal sealed class SkinPreferences
{
    private readonly string path;
    private readonly JavaScriptSerializer json = new JavaScriptSerializer { RecursionLimit = 8, MaxJsonLength = 8 * 1024 * 1024 };
    private Dictionary<string, SkinPreference> entries = new Dictionary<string, SkinPreference>(StringComparer.OrdinalIgnoreCase);
    internal bool ReadFailed { get; private set; }

    internal SkinPreferences(string dataDirectory)
    {
        path = Path.Combine(dataDirectory, "skin-preferences.json");
        if (!File.Exists(path)) return;
        try
        {
            var loaded = json.Deserialize<Dictionary<string, SkinPreference>>(File.ReadAllText(path));
            if (loaded == null) throw new InvalidDataException();
            foreach (var pair in loaded)
            {
                var item = pair.Value;
                if (!Guid.TryParseExact(pair.Key, "N", out _) || item == null) continue;
                if (item.Size < 0 || item.Size > 15) item.Size = 0;
                item.Tags = SkinPreference.ParseTags(String.Join(",", item.Tags ?? new string[0]));
                entries[pair.Key] = item;
            }
        }
        catch (Exception error) when (error is IOException || error is UnauthorizedAccessException ||
            error is ArgumentException || error is InvalidOperationException || error is InvalidDataException || error is FormatException || error is OverflowException)
        {
            entries.Clear();
            ReadFailed = true;
        }
    }

    internal SkinPreference For(StoredTheme theme)
    {
        return entries.TryGetValue(theme.FamilyId, out var preference) ? preference : new SkinPreference();
    }

    internal void Save(StoredTheme theme, bool? favorite = null, bool? inPool = null, int? size = null, string tags = null)
    {
        if (ReadFailed) throw new IOException("皮肤偏好文件无法读取，请检查 skin-preferences.json 后重启。");
        if (size < 0 || size > 15) throw new InvalidDataException("指针大小超出范围。");
        var old = For(theme);
        var updated = new SkinPreference {
            Favorite = favorite ?? old.Favorite, InPool = inPool ?? old.InPool,
            Size = size ?? old.Size, Tags = tags == null ? old.Tags : SkinPreference.ParseTags(tags)
        };
        var next = new Dictionary<string, SkinPreference>(entries, StringComparer.OrdinalIgnoreCase);
        if (!updated.Favorite && !updated.InPool && updated.Size == 0 && updated.Tags.Length == 0)
            next.Remove(theme.FamilyId);
        else next[theme.FamilyId] = updated;
        string temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            File.WriteAllText(temp, json.Serialize(next), new UTF8Encoding(false));
            if (File.Exists(path)) File.Replace(temp, path, null);
            else File.Move(temp, path);
            entries = next;
        }
        finally { if (File.Exists(temp)) File.Delete(temp); }
    }
}
