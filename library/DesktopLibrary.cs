using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;

internal sealed class CursorRole
{
    public readonly string Id, Label;
    private readonly string[] aliases;
    private CursorRole(string id, string label, params string[] aliases)
    {
        Id = id; Label = label;
        this.aliases = new[] { id, label }.Concat(aliases).Select(Normalize).ToArray();
    }
    public bool Matches(string name) { return aliases.Contains(Normalize(name)); }
    private static string Normalize(string value)
    {
        return new string(value.Where(char.IsLetterOrDigit).Select(char.ToLowerInvariant).ToArray());
    }

    public static readonly CursorRole[] All = {
        new CursorRole("Arrow", "普通选择", "normal", "pointer", "正常选择", "正常"),
        new CursorRole("Help", "帮助选择", "help select", "帮助"),
        new CursorRole("AppStarting", "后台工作", "working", "work", "working in background", "后台运行"),
        new CursorRole("Wait", "忙碌", "busy", "等待"),
        new CursorRole("Crosshair", "精确选择", "precision", "precision select", "cross", "十字"),
        new CursorRole("IBeam", "文本选择", "text", "text select", "beam", "文本"),
        new CursorRole("NWPen", "手写", "handwriting", "handwrt", "pen"),
        new CursorRole("No", "不可用", "unavailable", "unavailiable", "forbidden", "not allowed"),
        new CursorRole("SizeNS", "垂直调整", "resizeNS", "vertical", "vertical resize", "veritical", "veritical resize", "vert", "ns", "上下"),
        new CursorRole("SizeWE", "水平调整", "resizeEW", "horizontal", "horizontal resize", "horz", "levelling", "leveling", "ew", "we", "左右"),
        new CursorRole("SizeNWSE", "左上／右下调整", "resizeNWSE", "diagonal 1", "diagonal resize 1", "dgn1", "diag1", "resize1", "nwse"),
        new CursorRole("SizeNESW", "右上／左下调整", "resizeNESW", "diagonal 2", "diagonal resize 2", "dgn2", "diag2", "resize2", "nesw"),
        new CursorRole("SizeAll", "移动", "move"),
        new CursorRole("UpArrow", "备用选择", "alternate", "alternate select", "alt"),
        new CursorRole("Hand", "链接选择", "link", "link select", "链接")
    };
}

internal sealed class ThemeDraft
{
    public string Name;
    public readonly Dictionary<string, byte[]> Files = new Dictionary<string, byte[]>(StringComparer.OrdinalIgnoreCase);
    public readonly Dictionary<string, string> References = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    public readonly Dictionary<string, string> Roles = new Dictionary<string, string>(StringComparer.Ordinal);
    public readonly List<string> Notes = new List<string>();
}

internal sealed class StoredTheme
{
    public string Id { get; set; }
    public string FamilyId { get; set; }
    public long Revision { get; set; }
    public string Name { get; set; }
    public Dictionary<string, string> Roles { get; set; }
    public Dictionary<string, string> Files { get; set; }
    public override string ToString() { return Name; }
}

internal sealed class DesktopLibrary
{
    private const long MaxBytes = 100L * 1024 * 1024;
    private const int MaxEntries = 512;
    private const int MaxMetadata = 64 * 1024;
    private const int MaxSavedManifest = 512 * 1024;
    private readonly string root;
    private readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = MaxSavedManifest, RecursionLimit = 20 };
    private static readonly Regex AssetName = new Regex(@"\A[a-f0-9]{64}\.(cur|ani)\z", RegexOptions.CultureInvariant);
    private static readonly Regex Reserved = new Regex(@"\A(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|\z)", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    public DesktopLibrary(string libraryRoot) { root = Path.GetFullPath(libraryRoot); }
    public static string LocalRoot { get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "CursorStudio", "library"); } }

    public void CleanupAbandonedImports()
    {
        if (!Directory.Exists(root) || IsLink(root)) return;
        foreach (string directory in Directory.EnumerateDirectories(root, ".staging-*"))
        {
            Guid id;
            if (!Guid.TryParseExact(Path.GetFileName(directory).Substring(9), "N", out id) || IsLink(directory) ||
                Directory.GetLastWriteTimeUtc(directory) > DateTime.UtcNow.AddHours(-24)) continue;
            try
            {
                if (Directory.EnumerateDirectories(directory).Any()) continue;
                string[] files = Directory.EnumerateFiles(directory).ToArray();
                if (files.Any(file => IsLink(file) || (Path.GetFileName(file) != "theme.json" && !AssetName.IsMatch(Path.GetFileName(file))))) continue;
                foreach (string file in files) File.Delete(file);
                Directory.Delete(directory, false);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }

    public List<StoredTheme> List(bool deleted = false)
    {
        if (!Directory.Exists(root)) return new List<StoredTheme>();
        var themes = new List<StoredTheme>();
        foreach (string folder in Directory.EnumerateDirectories(root))
        {
            StoredTheme theme = ReadManifest(folder);
            if (theme != null) themes.Add(theme);
        }
        return themes.GroupBy(theme => theme.FamilyId, StringComparer.OrdinalIgnoreCase)
            .Select(group => group.OrderByDescending(theme => theme.Revision).ThenByDescending(theme => theme.Id).First())
            .Where(theme => File.Exists(TrashMarker(theme)) == deleted)
            .OrderBy(theme => theme.Name, StringComparer.CurrentCultureIgnoreCase).ToList();
    }

    private StoredTheme ReadManifest(string folder)
    {
        try
        {
            Guid id;
            if (!Guid.TryParseExact(Path.GetFileName(folder), "N", out id) || IsLink(folder)) return null;
            string manifest = Path.Combine(folder, "theme.json");
            if (!File.Exists(manifest) || IsLink(manifest) || new FileInfo(manifest).Length > MaxSavedManifest) return null;
            StoredTheme theme = json.Deserialize<StoredTheme>(File.ReadAllText(manifest));
            if (theme == null || theme.Id != id.ToString("N") || String.IsNullOrWhiteSpace(theme.Name) || theme.Roles == null) return null;
            if (String.IsNullOrEmpty(theme.FamilyId)) theme.FamilyId = theme.Id;
            Guid family;
            return Guid.TryParseExact(theme.FamilyId, "N", out family) ? theme : null;
        }
        catch (ArgumentException) { return null; }
        catch (InvalidOperationException) { return null; }
        catch (IOException) { return null; }
        catch (UnauthorizedAccessException) { return null; }
    }

    internal StoredTheme OriginalTheme(StoredTheme theme)
    {
        if (theme.Id == theme.FamilyId) return theme;
        Guid family;
        if (!Guid.TryParseExact(theme.FamilyId, "N", out family)) return null;
        var original = ReadManifest(Path.Combine(root, family.ToString("N")));
        return original != null && original.FamilyId == theme.FamilyId && original.Revision == 0 ? original : null;
    }

    internal static string MappedAsset(StoredTheme theme, string role)
    {
        string asset;
        return theme != null && theme.Roles.TryGetValue(role, out asset) ? asset : null;
    }

    internal void RestoreOriginalRole(ThemeDraft draft, StoredTheme current, StoredTheme original, string role)
    {
        if (original == null) throw new InvalidDataException("找不到这套皮肤最初保存的版本。");
        string expected = MappedAsset(original, role);
        if (expected == null) { draft.Roles.Remove(role); return; }
        string source = CatalogAsset(original, expected) ?? CatalogAsset(current, expected);
        if (source == null) throw new InvalidDataException("原始指针文件已缺失，无法恢复这个角色。");
        string label = original.Files?.FirstOrDefault(item => item.Value == expected).Key ?? role + Path.GetExtension(expected);
        if (CatalogAsset(current, expected) != null)
        {
            if (!draft.References.TryGetValue(label, out string hash) || hash != expected)
            {
                string existing = draft.References.FirstOrDefault(item => item.Value == expected).Key;
                if (existing != null) label = existing;
                else
                {
                    label = AvailableLabel(draft, label);
                    draft.References.Add(label, expected);
                }
            }
        }
        else
        {
            if (new FileInfo(source).Length > CursorFileValidation.MaxFileBytes)
                throw new InvalidDataException("原始指针文件超过大小限制。");
            byte[] bytes = File.ReadAllBytes(source);
            if (Hash(bytes) + Path.GetExtension(expected) != expected)
                throw new InvalidDataException("原始指针文件已更改，无法恢复这个角色。");
            label = AvailableLabel(draft, label);
            draft.Files.Add(label, bytes);
        }
        draft.Roles[role] = label;
    }

    private static string AvailableLabel(ThemeDraft draft, string label)
    {
        string name = label;
        for (int suffix = 2; draft.Files.ContainsKey(name) || draft.References.ContainsKey(name); suffix++)
            name = Path.GetFileNameWithoutExtension(label) + " (" + suffix + ")" + Path.GetExtension(label);
        return name;
    }

    public string ManifestPath(StoredTheme theme) { return Path.Combine(ThemeDirectory(theme), "theme.json"); }

    public string AssetPath(StoredTheme theme, string role)
    {
        string asset;
        if (!theme.Roles.TryGetValue(role, out asset) || asset == null || !AssetName.IsMatch(asset)) return null;
        return CatalogAsset(theme, asset);
    }

    internal string CatalogAsset(StoredTheme theme, string asset)
    {
        if (asset == null || !AssetName.IsMatch(asset)) return null;
        string path = Path.Combine(ThemeDirectory(theme), asset);
        return File.Exists(path) && !IsLink(path) ? path : null;
    }

    private string ThemeDirectory(StoredTheme theme)
    {
        Guid id;
        if (!Guid.TryParseExact(theme.Id, "N", out id)) throw new InvalidDataException("皮肤 ID 无效");
        string folder = Path.Combine(root, id.ToString("N"));
        if (IsLink(folder)) throw new InvalidDataException("皮肤库中的路径是链接");
        return folder;
    }

    public ThemeDraft BeginEdit(StoredTheme source)
    {
        var draft = new ThemeDraft { Name = source.Name };
        var files = source.Files ?? source.Roles.ToDictionary(pair => pair.Key + Path.GetExtension(pair.Value), pair => pair.Value);
        foreach (var item in files) draft.References.Add(item.Key, item.Value);
        foreach (var role in source.Roles)
        {
            var match = files.Where(item => item.Value == role.Value)
                .OrderByDescending(item => String.Equals(Path.GetFileNameWithoutExtension(item.Key), role.Key, StringComparison.OrdinalIgnoreCase))
                .Select(item => item.Key).FirstOrDefault();
            if (match != null) draft.Roles.Add(role.Key, match);
        }
        return draft;
    }

    public void Rename(StoredTheme theme, string name)
    {
        string validated = ValidateName(name);
        string manifest = ManifestPath(theme);
        string replacement = manifest + "." + Guid.NewGuid().ToString("N") + ".tmp";
        string prior = theme.Name;
        theme.Name = validated;
        try { WriteDurably(replacement, Encoding.UTF8.GetBytes(json.Serialize(theme))); File.Replace(replacement, manifest, null); }
        catch { theme.Name = prior; throw; }
        finally { if (File.Exists(replacement)) File.Delete(replacement); }
    }

    public StoredTheme FindDuplicate(ThemeDraft draft)
    {
        var roles = new Dictionary<string, string>();
        foreach (var item in draft.Roles)
        {
            byte[] bytes;
            if (draft.Files.TryGetValue(item.Value, out bytes)) roles[item.Key] = Hash(bytes) + Path.GetExtension(item.Value).ToLowerInvariant();
        }
        return List().FirstOrDefault(theme => theme.Roles.Count == roles.Count && roles.All(item =>
        {
            string existing;
            return theme.Roles.TryGetValue(item.Key, out existing) && String.Equals(item.Value, existing, StringComparison.Ordinal);
        }));
    }

    public void SetDeleted(StoredTheme theme, bool deleted)
    {
        string marker = TrashMarker(theme);
        if (deleted)
        {
            if (!File.Exists(marker)) WriteDurably(marker, Encoding.UTF8.GetBytes(DateTime.UtcNow.ToString("O")));
        }
        else if (File.Exists(marker)) File.Delete(marker);
    }

    private string TrashMarker(StoredTheme theme)
    {
        Guid family;
        if (!Guid.TryParseExact(theme.FamilyId, "N", out family)) throw new InvalidDataException("皮肤 ID 无效");
        return Path.Combine(root, ".deleted-" + family.ToString("N"));
    }

    private static string ValidateName(string name)
    {
        name = (name ?? "").Trim();
        if (name.Length == 0 || name.Length > 100 || name.Any(char.IsControl)) throw new InvalidDataException("请输入 1–100 字的皮肤名称");
        return name;
    }

    private static void WriteDurably(string path, byte[] bytes)
    {
        using (var stream = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None))
        {
            stream.Write(bytes, 0, bytes.Length);
            stream.Flush(true);
        }
    }

    public StoredTheme Save(ThemeDraft draft, StoredTheme previous = null)
    {
        string name = ValidateName(draft.Name);
        Directory.CreateDirectory(root);
        if (IsLink(root)) throw new InvalidDataException("皮肤库目录不能是链接");
        string id = Guid.NewGuid().ToString("N");
        var theme = new StoredTheme { Id = id, FamilyId = previous == null ? id : previous.FamilyId,
            Revision = previous == null ? 0 : Math.Max(previous.Revision + 1, DateTime.UtcNow.Ticks),
            Name = name, Roles = new Dictionary<string, string>(), Files = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) };
        string staging = Path.Combine(root, ".staging-" + id);
        Directory.CreateDirectory(staging);
        try
        {
            long total = 0;
            foreach (var entry in draft.References)
            {
                string source = CatalogAsset(previous, entry.Value);
                if (source == null) continue;
                long length = new FileInfo(source).Length;
                if (length > CursorFileValidation.MaxFileBytes || length > MaxBytes - total || theme.Files.Count >= MaxEntries)
                    throw new InvalidDataException("皮肤资源超过存储上限");
                total += length;
                string path = Path.Combine(staging, entry.Value);
                if (!File.Exists(path) && !CreateHardLink(path, source, IntPtr.Zero)) File.Copy(source, path);
                theme.Files.Add(entry.Key, entry.Value);
            }
            foreach (var entry in draft.Files)
            {
                if (entry.Value.Length > CursorFileValidation.MaxFileBytes || entry.Value.Length > MaxBytes - total || theme.Files.Count >= MaxEntries)
                    throw new InvalidDataException("皮肤资源超过存储上限");
                string extension = Path.GetExtension(entry.Key).ToLowerInvariant();
                if (!IsCursor(extension)) throw new InvalidDataException("皮肤资源格式无效");
                total += entry.Value.Length;
                string file = Hash(entry.Value) + extension;
                string path = Path.Combine(staging, file);
                if (!File.Exists(path)) WriteDurably(path, entry.Value);
                theme.Files.Add(entry.Key, file);
            }
            var checkedFiles = new HashSet<string>(previous == null ? Enumerable.Empty<string>() : previous.Roles.Values);
            var failedFiles = new HashSet<string>();
            foreach (CursorRole role in CursorRole.All)
            {
                string chosen, file;
                if (!draft.Roles.TryGetValue(role.Id, out chosen) || !theme.Files.TryGetValue(chosen, out file)) continue;
                if (checkedFiles.Add(file))
                {
                    try { CursorStudioNative.ValidateFile(Path.Combine(staging, file)); }
                    catch (System.ComponentModel.Win32Exception) { failedFiles.Add(file); }
                }
                if (failedFiles.Contains(file)) { draft.Notes.Add(role.Label + "：Windows 无法加载 " + chosen + "，改用系统默认。"); continue; }
                theme.Roles.Add(role.Id, file);
            }
            if (theme.Roles.Count == 0 && (previous == null || draft.Roles.Count != 0))
                throw new InvalidDataException("至少给一个角色分配有效的光标文件");
            // Keep the published revision immutable and move only once every mapped asset can be loaded.
            WriteDurably(Path.Combine(staging, "theme.json"), Encoding.UTF8.GetBytes(json.Serialize(theme)));
            Directory.Move(staging, Path.Combine(root, id));
            return theme;
        }
        finally
        {
            if (Directory.Exists(staging))
            {
                foreach (string file in Directory.EnumerateFiles(staging)) File.Delete(file);
                Directory.Delete(staging);
            }
        }
    }

    [System.Runtime.InteropServices.DllImport("kernel32.dll", EntryPoint = "CreateHardLinkW", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
    private static extern bool CreateHardLink(string path, string source, IntPtr reserved);

    internal ThemeDraft ReadRegisteredScheme(string name, IDictionary<string, string> roleFiles, CancellationToken token)
    {
        var importer = new ImportFiles(token);
        var draft = importer.Draft;
        draft.Name = new String((name ?? "").Where(c => !Char.IsControl(c)).Take(100).ToArray()).Trim();
        if (draft.Name.Length == 0) draft.Name = "Windows 指针方案";
        var labels = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (CursorRole role in CursorRole.All)
        {
            token.ThrowIfCancellationRequested();
            if (!roleFiles.TryGetValue(role.Id, out string file)) continue;
            if (!labels.TryGetValue(file, out string label))
            {
                label = role.Id + "/" + Path.GetFileName(file);
                labels.Add(file, label);
                try { importer.ReadFile(file, label); }
                catch (Exception error) when (error is IOException || error is InvalidDataException || error is UnauthorizedAccessException || error is ArgumentException)
                { draft.Notes.Add(role.Label + "：无法读取指针文件。"); }
            }
            if (draft.Files.ContainsKey(label)) draft.Roles.Add(role.Id, label);
        }
        if (draft.Roles.Count == 0) throw new InvalidDataException("方案中没有可以导入的指针文件。");
        return draft;
    }

    internal ThemeDraft ReadStoreArchive(string source, string name, string folder, string[] filenames, CancellationToken token)
    {
        if (filenames.Length != CursorRole.All.Length || folder == null)
            throw new InvalidDataException("商店的指针角色表无效。");
        var batch = new ImportFiles(token);
        batch.ReadZip(source, folder);
        var draft = batch.Draft;
        draft.Name = name;
        for (int i = 0; i < CursorRole.All.Length; i++)
        {
            string[] matches = draft.Files.Keys.Where(file =>
                String.Equals(Path.GetFileName(file), filenames[i], StringComparison.OrdinalIgnoreCase)).Take(2).ToArray();
            if (matches.Length != 1)
            {
                string reason = draft.Notes.FirstOrDefault(note => note.Contains("/" + filenames[i] + "："));
                throw new InvalidDataException("最新版无法导入「" + CursorRole.All[i].Label + "」。" + reason);
            }
            draft.Roles.Add(CursorRole.All[i].Id, matches[0]);
        }
        foreach (string extra in draft.Files.Keys.Except(draft.Roles.Values, StringComparer.OrdinalIgnoreCase).ToArray())
            draft.Files.Remove(extra);
        return draft;
    }

    public ThemeDraft Read(string[] inputs, CancellationToken token)
    {
        if (inputs.Length == 0) throw new InvalidDataException("未选择文件");
        var batch = new ImportFiles(token);
        try
        {
            if (inputs.Length == 1 && Directory.Exists(inputs[0])) batch.ReadDirectory(Path.GetFullPath(inputs[0]), "");
            else if (inputs.Length == 1 && Path.GetExtension(inputs[0]).Equals(".zip", StringComparison.OrdinalIgnoreCase)) batch.ReadZip(inputs[0]);
            else
            {
                if (inputs.Any(path => !IsCursor(Path.GetExtension(path)))) throw new InvalidDataException("一次选择一个 ZIP、一个文件夹，或一组 CUR／ANI 文件");
                foreach (string path in inputs) batch.ReadFile(path, Path.GetFileName(path));
            }
        }
        catch (InvalidDataException) { throw; }
        catch (IOException error) { throw new InvalidDataException("读取导入包失败：" + error.Message, error); }

        ThemeDraft draft = batch.Draft;
        draft.Name = Directory.Exists(inputs[0]) ? new DirectoryInfo(inputs[0]).Name : Path.GetFileNameWithoutExtension(inputs[0]);
        if (String.IsNullOrWhiteSpace(draft.Name)) draft.Name = "新皮肤";
        if (draft.Files.Count == 0) throw new InvalidDataException("找不到有效的 CUR／ANI。" + String.Join("；", draft.Notes.Take(3)));

        var mappings = new List<Dictionary<string, string[]>>();
        foreach (var entry in batch.Metadata.Where(pair => Path.GetExtension(pair.Key).Equals(".json", StringComparison.OrdinalIgnoreCase)))
        {
            try
            {
                var fields = json.DeserializeObject(Decode(entry.Value)) as Dictionary<string, object>;
                object version, roleMap, title;
                if (fields == null || !fields.TryGetValue("schemaVersion", out version) || !(version is int) || (int)version != 1 ||
                    !fields.TryGetValue("roles", out roleMap) || !(roleMap is Dictionary<string, object>))
                    throw new InvalidDataException("清单版本或角色表不受支持");
                if (fields.TryGetValue("name", out title) && title is string && ((string)title).Trim().Length > 0) draft.Name = (string)title;
                mappings.Add(ReadMappings(((Dictionary<string, object>)roleMap).Where(pair => pair.Value is string)
                    .Select(pair => new KeyValuePair<string, string>(pair.Key, (string)pair.Value)), entry.Key, draft));
            }
            catch (Exception error) when (error is ArgumentException || error is InvalidOperationException || error is InvalidDataException)
            { draft.Notes.Add(entry.Key + "：" + error.Message + "。可以手动映射。"); }
        }
        var infMappings = batch.Metadata.Where(pair => Path.GetExtension(pair.Key).Equals(".inf", StringComparison.OrdinalIgnoreCase))
            .Select(pair => ReadMappings(InfPairs(Decode(pair.Value)), pair.Key, draft)).ToList();
        foreach (CursorRole role in CursorRole.All)
        {
            token.ThrowIfCancellationRequested();
            var candidates = Candidates(mappings, role.Id);
            if (candidates.Length == 0) candidates = Candidates(infMappings, role.Id);
            if (candidates.Length == 0)
                candidates = draft.Files.Keys.Where(file => role.Matches(Path.GetFileNameWithoutExtension(file))).ToArray();
            if (candidates.Length == 1) draft.Roles.Add(role.Id, candidates[0]);
            if (candidates.Length > 1) draft.Notes.Add(role.Label + " 有多个候选，请手动选择。");
        }
        return draft;
    }

    private static string[] Candidates(IEnumerable<Dictionary<string, string[]>> groups, string id)
    {
        return groups.Where(group => group.ContainsKey(id)).SelectMany(group => group[id]).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
    }

    private static Dictionary<string, string[]> ReadMappings(IEnumerable<KeyValuePair<string, string>> entries, string meta, ThemeDraft draft)
    {
        var map = new Dictionary<string, string[]>();
        foreach (CursorRole role in CursorRole.All)
        {
            var paths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var pair in entries.Where(pair => role.Matches(pair.Key)))
            {
                try
                {
                    string target = SafePath(pair.Value);
                    int parent = meta.LastIndexOf('/');
                    if (parent >= 0) target = meta.Substring(0, parent + 1) + target;
                    if (draft.Files.ContainsKey(target)) paths.Add(target);
                }
                catch (InvalidDataException) { }
            }
            if (paths.Count > 0) map.Add(role.Id, paths.ToArray());
        }
        return map;
    }

    private static IEnumerable<KeyValuePair<string, string>> InfPairs(string contents)
    {
        bool data = false;
        using (var reader = new StringReader(contents))
            for (string raw = reader.ReadLine(); raw != null; raw = reader.ReadLine())
            {
                string line = raw.Trim();
                if (line.StartsWith("[", StringComparison.Ordinal))
                    data = line.Equals("[Cursors]", StringComparison.OrdinalIgnoreCase) || line.Equals("[Strings]", StringComparison.OrdinalIgnoreCase);
                else if (data && !line.StartsWith(";", StringComparison.Ordinal))
                {
                    int equals = line.IndexOf('=');
                    if (equals > 0) yield return new KeyValuePair<string, string>(line.Substring(0, equals).Trim(), line.Substring(equals + 1).Trim().Trim('"'));
                }
            }
    }

    private static string Decode(byte[] bytes)
    {
        using (var reader = new StreamReader(new MemoryStream(bytes), Encoding.UTF8, true)) return reader.ReadToEnd();
    }

    private static bool IsLink(string path) { return (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0; }
    private static bool IsCursor(string extension) { return extension.Equals(".cur", StringComparison.OrdinalIgnoreCase) || extension.Equals(".ani", StringComparison.OrdinalIgnoreCase); }
    private static string Hash(byte[] bytes)
    {
        using (var sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-", "").ToLowerInvariant();
    }
    private static string SafePath(string input)
    {
        string path = input.Replace('\\', '/').Normalize(NormalizationForm.FormC);
        if (path.Length == 0 || path.Length > 360 || path.Split('/').Any(part => part.Length == 0 || part.Length > 255 ||
            part == "." || part == ".." || part.EndsWith(" ", StringComparison.Ordinal) || part.EndsWith(".", StringComparison.Ordinal) ||
            Reserved.IsMatch(part) || part.Any(c => char.IsControl(c) || "<>:\"|?*".IndexOf(c) >= 0)))
            throw new InvalidDataException("导入包中存在无效路径：" + input);
        return path;
    }

    private sealed class ImportFiles
    {
        public readonly ThemeDraft Draft = new ThemeDraft();
        public readonly Dictionary<string, byte[]> Metadata = new Dictionary<string, byte[]>(StringComparer.OrdinalIgnoreCase);
        private readonly HashSet<string> seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        private readonly CancellationToken token;
        private long total;
        public ImportFiles(CancellationToken token) { this.token = token; }

        private string Register(string name, long length)
        {
            token.ThrowIfCancellationRequested();
            string path = SafePath(name);
            if (!seen.Add(path)) throw new InvalidDataException("导入包中有重复路径：" + path);
            if (seen.Count > MaxEntries || length > MaxBytes - total || length < 0) throw new InvalidDataException("导入包超过 512 项或 100 MiB");
            total += length;
            return path;
        }

        public void ReadZip(string source, string folder = null)
        {
            if (IsLink(source)) throw new InvalidDataException("不能导入链接文件");
            using (var stream = File.OpenRead(source))
            {
                if (stream.Length > MaxBytes) throw new InvalidDataException("ZIP 文件超过 100 MiB");
                using (var archive = new ZipArchive(stream, ZipArchiveMode.Read))
                {
                    if (folder != null && archive.Entries.Count > 8192)
                        throw new InvalidDataException("商店 ZIP 文件目录超出限制。");
                    foreach (ZipArchiveEntry entry in archive.Entries)
                    {
                        if (folder != null)
                        {
                            string entryPath = entry.FullName.Replace('\\', '/');
                            bool matches = folder.Length == 0 ? !entryPath.Contains("/") :
                                ("/" + entryPath).IndexOf("/" + folder + "/", StringComparison.OrdinalIgnoreCase) >= 0;
                            if (!matches) continue;
                        }
                        bool directory = entry.FullName.EndsWith("/", StringComparison.Ordinal) || entry.FullName.EndsWith("\\", StringComparison.Ordinal);
                        if (((entry.ExternalAttributes >> 16) & 0xf000) == 0xa000 || (entry.ExternalAttributes & (int)FileAttributes.ReparsePoint) != 0)
                            throw new InvalidDataException("压缩包内包含链接");
                        string name = Register(directory ? entry.FullName.Substring(0, entry.FullName.Length - 1) : entry.FullName, entry.Length);
                        if (!directory) ReadResource(name, entry.Length, entry.Open);
                    }
                }
            }
        }

        public void ReadDirectory(string folder, string prefix)
        {
            if (IsLink(folder)) throw new InvalidDataException("文件夹包含链接，无法导入");
            foreach (string entry in Directory.EnumerateFileSystemEntries(folder))
            {
                string name = prefix + Path.GetFileName(entry);
                if ((File.GetAttributes(entry) & FileAttributes.Directory) != 0)
                {
                    Register(name, 0);
                    ReadDirectory(entry, name + "/");
                }
                else ReadFile(entry, name);
            }
        }

        public void ReadFile(string path, string name)
        {
            if (IsLink(path)) throw new InvalidDataException("导入来源包含链接");
            long size = new FileInfo(path).Length;
            ReadResource(Register(name, size), size, () => File.OpenRead(path));
        }

        private void ReadResource(string name, long size, Func<Stream> open)
        {
            string extension = Path.GetExtension(name);
            bool cursor = IsCursor(extension);
            string leaf = Path.GetFileName(name);
            bool metadata = extension.Equals(".inf", StringComparison.OrdinalIgnoreCase) ||
                leaf.Equals("manifest.json", StringComparison.OrdinalIgnoreCase) || leaf.Equals("theme.json", StringComparison.OrdinalIgnoreCase);
            if (!cursor && !metadata) return;
            if (size > (cursor ? CursorFileValidation.MaxFileBytes : MaxMetadata)) { Draft.Notes.Add(name + "：超过单文件大小限制"); return; }
            var bytes = new byte[(int)size];
            using (Stream stream = open())
            {
                for (int offset = 0; offset < bytes.Length;)
                {
                    token.ThrowIfCancellationRequested();
                    int read = stream.Read(bytes, offset, Math.Min(65536, bytes.Length - offset));
                    if (read == 0) throw new InvalidDataException("无法读完整个文件：" + name);
                    offset += read;
                }
                if (stream.ReadByte() != -1) throw new InvalidDataException("文件长度改变：" + name);
            }
            if (!cursor) { Metadata.Add(name, bytes); return; }
            CursorFileValidation.NormalizeAniRiffLength(bytes, extension);
            try { CursorFileValidation.Validate(bytes, extension); Draft.Files.Add(name, bytes); }
            catch (InvalidDataException error) { Draft.Notes.Add(name + "：" + error.Message); }
        }
    }
}
