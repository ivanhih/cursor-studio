using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal sealed partial class WebWindow : IDisposable
{
    private readonly DesktopLibrary library;
    private readonly SkinPreferences skinPreferences;
    private readonly SynchronizationContext dispatcher;
    private readonly Action<string> output;
    private readonly bool canWriteWindows;
    private readonly string lastSelection;
    private readonly string logFile;
    private readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 8 * 1024 * 1024, RecursionLimit = 16 };
    private readonly TaskCompletionSource<bool> ready = new TaskCompletionSource<bool>();
    private readonly CancellationTokenSource closed = new CancellationTokenSource();
    private readonly SemaphoreSlim rasterSlots = new SemaphoreSlim(2);
    private readonly SemaphoreSlim coverSlot = new SemaphoreSlim(1);
    private readonly PreviewCache cache;
    private readonly System.Windows.Forms.Timer selectionTimer = new System.Windows.Forms.Timer { Interval = 180 };
    private readonly Dictionary<string, string> defaults = ReadDefaultArtwork();
    private List<StoredTheme> themes = new List<StoredTheme>();
    private StoredTheme selected;
    private string active;
    private string family;
    private string system;
    private string systemKind;
    private int size = 1;
    private bool busy, checking, checkAgain;
    private bool recoveryProbed;
    private readonly Task<List<StoredTheme>> startupLibrary;
    private readonly Random random = new Random();
    private TaskCompletionSource<string> duplicateAnswer;
    private string duplicateKey;
    private CancellationTokenSource importing;

    public WebWindow(string root, string dataDirectory, SynchronizationContext dispatcher, Action<string> output)
    {
        library = new DesktopLibrary(root);
        skinPreferences = new SkinPreferences(dataDirectory);
        this.dispatcher = dispatcher;
        this.output = output;
        canWriteWindows = String.Equals(Path.GetFullPath(root), Path.GetFullPath(DesktopLibrary.LocalRoot), StringComparison.OrdinalIgnoreCase);
        lastSelection = Path.Combine(dataDirectory, "last-theme.txt");
        logFile = Path.Combine(dataDirectory, "operations.log");
        cache = new PreviewCache(Path.Combine(dataDirectory, "preview-cache"));
        startupLibrary = Task.Run(() => { var list = library.List(); library.CleanupAbandonedImports(); return list; });
        selectionTimer.Tick += (sender, args) => { selectionTimer.Stop(); WriteSelection(); };
    }

    public void Dispose()
    {
        if (selectionTimer.Enabled) WriteSelection();
        selectionTimer.Dispose();
        closed.Cancel();
        importing?.Cancel();
    }

    private void Post(object value)
    {
        if (!closed.IsCancellationRequested) output(json.Serialize(value));
    }

    private void BeginInvoke(Action task)
    {
        dispatcher.Post(ignored => { if (!closed.IsCancellationRequested) task(); }, null);
    }

    private void SetBusy(bool value, string action)
    {
        busy = value;
        Post(new { type = "busy", busy, action });
    }

    private void Notice(string message, string level = "", bool undo = false, bool cancel = false)
    { Post(new { type = "notice", message, level, undo, cancel }); }

    private void RefreshModel(bool selectionOnly = false)
    {
        StoredTheme original = selected == null ? null : library.OriginalTheme(selected);
        Post(new { type = selectionOnly ? "selection" : "model", selected = selected == null ? null : selected.Id, active, family, system, size,
            themes = selectionOnly ? null : themes.Select(theme => new { id = theme.Id, family = theme.FamilyId, name = theme.Name, count = theme.Roles.Count,
                animated = theme.Roles.Values.Count(file => file != null && file.EndsWith(".ani", StringComparison.OrdinalIgnoreCase)), cover = CoverRole(theme),
                preferences = skinPreferences.For(theme), eligible = Eligible(theme), peek = PeekSummary(theme) }).ToArray(),
            roles = selected == null ? new object[0] : CursorRole.All.Select(role =>
            {
                string file = library.AssetPath(selected, role.Id);
                bool preview = file != null || defaults.ContainsKey(role.Id);
                bool animated = file != null && file.EndsWith(".ani", StringComparison.OrdinalIgnoreCase);
                string source = file == null ? (selected.Roles.ContainsKey(role.Id) ? "文件缺失 · Windows 默认" : "Windows 默认") : "来自皮肤";
                string originalAsset = DesktopLibrary.MappedAsset(original, role.Id);
                bool canRestore = original != null && (originalAsset != DesktopLibrary.MappedAsset(selected, role.Id) ||
                    (file == null && originalAsset != null && library.CatalogAsset(original, originalAsset) != null));
                return (object)new { id = role.Id, title = role.Label, kind = file == null ? "default" : "custom",
                    canRestore, source, animated, preview };
            }).ToArray() });
    }

    private bool Eligible(StoredTheme theme)
    {
        return theme.Roles.Count > 0 && theme.Roles.Keys.All(role => library.AssetPath(theme, role) != null);
    }

    private List<StoredTheme> RefreshEligible()
    {
        var available = themes.Where(Eligible).ToList();
        Post(new { type = "availability", ids = available.Select(theme => theme.Id).ToArray() });
        return available;
    }

    private void ChangeSkinPreference(Dictionary<string, object> input)
    {
        var theme = themes.Find(item => item.Id == Get(input, "theme"));
        if (theme == null || busy)
        {
            Post(new { type = "skinPreference", theme = Get(input, "theme"), field = Get(input, "field"),
                error = "皮肤已变更或正在处理操作，请重试。" });
            return;
        }
        try
        {
            if (!input.TryGetValue("value", out object value)) return;
            switch (Get(input, "field"))
            {
                case "favorite" when value is bool favorite: skinPreferences.Save(theme, favorite: favorite); break;
                case "pool" when value is bool inPool: skinPreferences.Save(theme, inPool: inPool); break;
                case "tags" when value is string tags: skinPreferences.Save(theme, tags: tags); break;
                default: return;
            }
            Post(new { type = "skinPreference", theme = theme.Id, preferences = skinPreferences.For(theme), field = Get(input, "field") });
        }
        catch (Exception error)
        {
            Post(new { type = "skinPreference", theme = theme.Id, preferences = skinPreferences.For(theme),
                field = Get(input, "field"), error = "无法保存皮肤偏好。" + error.Message });
        }
    }

    private static string CoverRole(StoredTheme theme)
    {
        if (theme.Roles.ContainsKey("Arrow")) return "Arrow";
        var roles = CursorRole.All.Where(role => theme.Roles.ContainsKey(role.Id)).ToArray();
        CursorRole cover = roles.FirstOrDefault(role => theme.Roles[role.Id].EndsWith(".cur", StringComparison.OrdinalIgnoreCase)) ?? roles.FirstOrDefault();
        return cover == null ? null : cover.Id;
    }

    private static bool IsAnimatedRole(StoredTheme theme, string role)
    {
        string file;
        return role != null && theme.Roles.TryGetValue(role, out file) && file != null && file.EndsWith(".ani", StringComparison.OrdinalIgnoreCase);
    }

    private static CursorRole PeekRole(StoredTheme theme)
    {
        string cover = CoverRole(theme);
        if (IsAnimatedRole(theme, cover)) return CursorRole.All.First(role => role.Id == cover);
        return CursorRole.All.FirstOrDefault(role => IsAnimatedRole(theme, role.Id)) ?? CursorRole.All.FirstOrDefault(role => role.Id == cover);
    }

    private object PeekSummary(StoredTheme theme)
    {
        CursorRole role = PeekRole(theme);
        return CursorRole.All.OrderBy(item => item == role ? 0 : theme.Roles.ContainsKey(item.Id) ? 1 : defaults.ContainsKey(item.Id) ? 2 : 3)
            .Take(9).Select(item => new { id = item.Id, title = item.Label, animated = IsAnimatedRole(theme, item.Id),
                preview = theme.Roles.ContainsKey(item.Id) || defaults.ContainsKey(item.Id) }).ToArray();
    }

    private async Task ShowTrash()
    {
        var deleted = await Task.Run(() => library.List(true));
        Post(new { type = "trash", themes = deleted.Select(theme => new { family = theme.FamilyId, name = theme.Name }).ToArray() });
    }

    private static string Get(Dictionary<string, object> value, string key)
    {
        object data;
        return value.TryGetValue(key, out data) ? data as string : null;
    }

    private StoredTheme ManagedTheme(Dictionary<string, object> input)
    {
        string id = Get(input, "theme");
        return id == null ? selected : themes.Find(item => item.Id == id);
    }

    private void SelectTheme(StoredTheme theme, bool selectionOnly = false)
    {
        selected = theme;
        selectionTimer.Stop();
        if (theme != null) selectionTimer.Start();
        RefreshModel(selectionOnly);
    }

    private void WriteSelection()
    {
        if (selected == null) return;
        try { File.WriteAllText(lastSelection, selected.FamilyId); }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    internal async Task Receive(string message)
    {
        if (closed.IsCancellationRequested || message.Length > 256 * 1024) return;
        try
        {
            var input = json.Deserialize<Dictionary<string, object>>(message);
            if (input == null) return;
            switch (Get(input, "command"))
            {
                case "ready":
                    if (ready.Task.Status == TaskStatus.RanToCompletion)
                    {
                        RefreshModel();
                        if (system != null) PublishSystemStatus();
                        Post(new { type = "launchFade", animate = SystemInformation.IsMenuAnimationEnabled });
                        break;
                    }
                    themes = await startupLibrary;
                    string last = File.Exists(lastSelection) && new FileInfo(lastSelection).Length <= 64 ? File.ReadAllText(lastSelection).Trim() : "";
                    selected = themes.Find(item => item.FamilyId == last) ?? themes.FirstOrDefault();
                    RefreshModel();
                    Post(new { type = "launchFade", animate = SystemInformation.IsMenuAnimationEnabled });
                    ready.TrySetResult(true);
                    if (skinPreferences.ReadFailed) Notice("皮肤偏好文件无法读取，请检查 skin-preferences.json 后重启。", "error");
                    await CheckSystem();
                    break;
                case "select":
                    var theme = themes.Find(item => item.Id == Get(input, "theme"));
                    if (!busy && theme != null && (editSession == null || editSession.Theme == theme)) SelectTheme(theme, true);
                    break;
                case "preview":
                    await Preview(input);
                    break;
                case "pickSkin": await OpenImportPicker(); break;
                case "browseImportPicker": await BrowseImportPicker(input); break;
                case "submitImportPicker": await SubmitImportPicker(input); break;
                case "closeImportPicker": CloseImportPicker(input); break;
                case "scanWindowsSchemes": await ScanWindowsSchemes(); break;
                case "importWindowsSchemes": await ImportWindowsSchemes(input); break;
                case "importStoreSkin": await ImportStoreSkin(input); break;
                case "dismissWindowsScan": DismissWindowsScan(Get(input, "key")); break;
                case "drop":
                    if (!busy && importPicker == null)
                    {
                        string[] paths = GetPaths(input);
                        if (paths.Length > 0) await Import(paths);
                    }
                    break;
                case "cancel":
                    if (importing != null) importing.Cancel();
                    break;
                case "example":
                    if (!busy) await Example();
                    break;
                case "editMap":
                    StoredTheme edit = ManagedTheme(input);
                    if (!busy && edit != null) OpenMapping(edit, Get(input, "role"));
                    break;
                case "mappingSubmit": SubmitMapping(input); break;
                case "resetRole":
                    if (!busy) ResetRole(Get(input, "role"));
                    break;
                case "mappingCancel": CancelMapping(input); break;
                case "mappingDiscard": editSession = null; dirtySize = false; break;
                case "mappingUpload":
                    var uploadSession = CurrentMapping(input);
                    if (uploadSession != null)
                        Post(new { type = "chooseMappingFiles", key = uploadSession.Key, multiple = uploadSession.SingleRole == null });
                    else Post(new { type = "mappingUploadDone", key = Get(input, "key") });
                    break;
                case "mappingDrop":
                    await UploadMapping(input, GetPaths(input));
                    Post(new { type = "mappingUploadDone", key = Get(input, "key") });
                    break;
                case "duplicateResponse":
                    if (duplicateKey == Get(input, "key")) duplicateAnswer?.TrySetResult(Get(input, "choice"));
                    break;
                case "focused":
                    if (ready.Task.Status == TaskStatus.RanToCompletion) await CheckSystem();
                    break;
                case "skinPreference": ChangeSkinPreference(input); break;
                case "refreshAvailability": RefreshEligible(); break;
                case "randomApply":
                    await ApplyRandom(Get(input, "manual") == "yes", Get(input, "pool") == "selected");
                    break;
                case "shortcut":
                    await ApplyShortcut(Get(input, "action"));
                    break;
                case "requestClose":
                    if (busy) Post(new { type = "quitBlocked" });
                    else if (editSession != null || dirtySize) Post(new { type = "leaveRequested" });
                    else Post(new { type = "quitApproved" });
                    break;
                case "dirtySize":
                    object dirty;
                    dirtySize = input.TryGetValue("dirty", out dirty) && dirty is bool && (bool)dirty;
                    break;
                case "closeWindow":
                    if (!busy) Post(new { type = "quitApproved" });
                    else Post(new { type = "quitBlocked" });
                    break;
                case "rename":
                    StoredTheme renamed = ManagedTheme(input);
                    if (!busy && renamed != null)
                    {
                        string previousSelection = selected == null ? null : selected.Id;
                        await Task.Run(() => library.Rename(renamed, Get(input, "name")));
                        themes = await Task.Run(() => library.List());
                        selected = themes.Find(item => item.Id == previousSelection);
                        RefreshModel(); Notice("名称已更新。"); await CheckSystem();
                    }
                    break;
                case "deleteTheme":
                    StoredTheme deleted = ManagedTheme(input);
                    if (!busy && deleted != null)
                    {
                        await Task.Run(() => library.SetDeleted(deleted, true));
                        themes = await Task.Run(() => library.List());
                        if (selected != null && selected.Id == deleted.Id) selected = null;
                        RefreshModel(); Notice("已移到回收站。");
                    }
                    break;
                case "trash":
                    if (!busy) await ShowTrash();
                    break;
                case "restoreTheme":
                    if (!busy)
                    {
                        var deletedThemes = await Task.Run(() => library.List(true));
                        StoredTheme restore = deletedThemes.Find(item => item.FamilyId == Get(input, "family"));
                        if (restore != null) await Task.Run(() => library.SetDeleted(restore, false));
                        themes = await Task.Run(() => library.List());
                        RefreshModel(); await ShowTrash();
                    }
                    break;
                case "system":
                    string action = Get(input, "action");
                    object requestedSize;
                    int requestedLevel = input.TryGetValue("size", out requestedSize) && requestedSize is int ? (int)requestedSize : 0;
                    if (busy || requestedLevel < 0 || requestedLevel > 15 ||
                        (action != "Apply" && action != "Undo" && action != "Reset" && action != "Recover")) break;
                    StoredTheme target = null;
                    if (action == "Apply" && input.ContainsKey("theme"))
                    {
                        string themeId = Get(input, "theme");
                        target = themes.Find(item => item.Id == themeId);
                        if (target == null) { Notice("这套皮肤已不在皮肤库中。", "error"); break; }
                        requestedLevel = skinPreferences.For(target).Size;
                        if (dirtySize || (editSession != null && editSession.Dirty) || importPicker != null)
                        { Notice("请先处理当前的修改或导入，再应用皮肤。", "error"); break; }
                    }
                    await SystemAction(action, action == "Apply" ? requestedLevel : 0, target);
                    break;
            }
        }
        catch (Exception error)
        {
            if (closed.IsCancellationRequested) return;
            if (!ready.Task.IsCompleted)
            {
                ready.TrySetException(error);
                Post(new { type = "launchFade", animate = false });
            }
            Notice(error.Message, "error");
        }
    }

    private async Task Preview(Dictionary<string, object> input)
    {
        object identifier, withAnimation, forCover, forPeek, rawDpi, rawPixels;
        if (!input.TryGetValue("id", out identifier) || !(identifier is int)) return;
        int id = (int)identifier;
        string themeId = Get(input, "theme"), role = Get(input, "role");
        string draftVersion = Get(input, "draft");
        string editKey = Get(input, "edit");
        bool animate = input.TryGetValue("animate", out withAnimation) && withAnimation is bool && (bool)withAnimation;
        bool cover = input.TryGetValue("cover", out forCover) && forCover is bool && (bool)forCover;
        bool peek = input.TryGetValue("peek", out forPeek) && forPeek is bool && (bool)forPeek;
        int dpi = input.TryGetValue("dpi", out rawDpi) && rawDpi is int ? Math.Max(75, Math.Min(400, (int)rawDpi)) : 100;
        int pixels = input.TryGetValue("pixels", out rawPixels) && rawPixels is int ? Math.Max(16, Math.Min(256, (int)rawPixels)) : 0;
        StoredTheme theme = themes.Find(item => item.Id == themeId);
        string currentArtwork = CurrentWindowsArtwork(themeId, role);
        CursorArtwork.Preview asset = null;
        if ((theme != null || currentArtwork != null) && CursorRole.All.Any(item => item.Id == role))
        {
            var slots = cover ? coverSlot : rasterSlots;
            await slots.WaitAsync(closed.Token);
            try
            {
                if (currentArtwork != null && windowsScheme?.Id == themeId)
                    asset = await Task.Run(() => ReadArtwork(currentArtwork, animate, dpi, pixels));
                else if (theme != null && (selected != null && selected.Id == themeId || cover && !animate && CoverRole(theme) == role || peek))
                {
                    string fallback;
                    defaults.TryGetValue(role, out fallback);
                    var draft = editSession;
                    if (editKey != null)
                    {
                        object index;
                        if (draft != null && draft.Open && draft.Key == editKey && draft.Theme.Id == themeId &&
                            draft.SingleRole?.Id == role && input.TryGetValue("asset", out index) && index is int)
                        {
                            string[] assets = draft.Assets();
                            int at = (int)index;
                            if (at >= -1 && at < assets.Length)
                            {
                                asset = await PreviewMappingArtwork(draft, at == -1 ? null : assets[at], fallback, animate, dpi, pixels);
                            }
                        }
                    }
                    else if (draftVersion != null && draft != null && draft.Theme.Id == themeId && draft.PreviewVersion == draftVersion)
                    {
                        string file;
                        draft.Draft.Roles.TryGetValue(role, out file);
                        asset = await PreviewMappingArtwork(draft, file, fallback, animate, dpi, pixels);
                    }
                    else if (draftVersion == null)
                    {
                        asset = await Task.Run(() =>
                        {
                            string path = library.AssetPath(theme, role) ?? fallback;
                            return ReadArtwork(path, animate, dpi, pixels);
                        });
                    }
                }
            }
            catch (Exception error) when (error is IOException || error is InvalidDataException || error is System.ComponentModel.Win32Exception ||
                error is ArgumentException || error is UnauthorizedAccessException) { }
            finally { slots.Release(); }
        }
        Post(new { type = "preview", id, asset });
    }

    private CursorArtwork.Preview ReadArtwork(string path, bool animate, int dpi, int pixels)
    {
        bool hit;
        return path == null ? null : cache.Get(path, animate, out hit, dpi, pixels);
    }

    private Task<CursorArtwork.Preview> PreviewMappingArtwork(MappingSession draft, string file, string fallback, bool animate, int dpi, int pixels)
    {
        string reference = null;
        byte[] bytes = null;
        if (file != null)
        {
            draft.Draft.Files.TryGetValue(file, out bytes);
            draft.Draft.References.TryGetValue(file, out reference);
        }
        return Task.Run(() =>
        {
            if (bytes != null) return CursorArtwork.ReadBytes(bytes, Path.GetExtension(file), animate, pixels);
            string path = library.CatalogAsset(draft.Theme, reference) ?? fallback;
            return ReadArtwork(path, animate, dpi, pixels);
        });
    }

    private static Dictionary<string, string> ReadDefaultArtwork()
    {
        var assets = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        string windows = Environment.GetFolderPath(Environment.SpecialFolder.Windows);
        string mouse = Path.Combine(windows, "Cursors") + Path.DirectorySeparatorChar;
        string theme = Path.Combine(windows, "Resources", "Themes", "aero.theme");
        if (!File.Exists(theme)) return assets;
        bool inside = false;
        foreach (string raw in File.ReadLines(theme))
        {
            string line = raw.Trim();
            if (line.StartsWith("[", StringComparison.Ordinal)) { inside = line.Equals(@"[Control Panel\Cursors]", StringComparison.OrdinalIgnoreCase); continue; }
            int equals = line.IndexOf('=');
            if (!inside || equals < 1) continue;
            string value = Environment.ExpandEnvironmentVariables(line.Substring(equals + 1).Trim());
            if (value.StartsWith(mouse, StringComparison.OrdinalIgnoreCase) && File.Exists(value)) assets[line.Substring(0, equals).Trim()] = value;
        }
        return assets;
    }

    private async Task Import(string[] paths)
    {
        if (busy) return;
        SetBusy(true, "Import");
        try
        {
            var queue = paths.Where(path => Directory.Exists(path) || path.EndsWith(".zip", StringComparison.OrdinalIgnoreCase))
                .Select(path => new[] { path }).ToList();
            var loose = paths.Where(path => !Directory.Exists(path) && !path.EndsWith(".zip", StringComparison.OrdinalIgnoreCase)).ToArray();
            if (loose.Length > 0) queue.Add(loose);
            foreach (string[] source in queue)
            {
                ThemeDraft draft;
                using (var token = new CancellationTokenSource())
                {
                    importing = token;
                    Notice("正在读取并检查皮肤文件…", cancel: true);
                    try { draft = await Task.Run(() => library.Read(source, token.Token)); }
                    finally { importing = null; }
                }
                Notice("");
                if (!await ConfirmImportMapping(draft)) { Notice("已取消导入。"); return; }
                StoredTheme existing = await Task.Run(() => library.FindDuplicate(draft));
                if (existing != null)
                {
                    string choice = await ChooseDuplicate();
                    if (choice == "open") { SelectTheme(existing); Notice("已选中已有皮肤。"); continue; }
                    if (choice != "copy") { Notice("已取消导入。"); return; }
                }
                Notice("正在保存到本地皮肤库…");
                await Save(draft);
            }
        }
        catch (OperationCanceledException) { Notice("已取消导入。"); }
        catch (Exception error) { Notice("导入失败。" + error.Message, "error"); }
        finally { SetBusy(false, null); await CheckSystem(); }
    }

    private async Task Example()
    {
        SetBusy(true, "Example");
        try
        {
            var draft = new ThemeDraft { Name = "Cursor Studio 内置示例" };
            draft.Files.Add("arrow.cur", CursorExamples.Arrow());
            draft.Files.Add("busy.ani", CursorExamples.Busy());
            draft.Roles.Add("Arrow", "arrow.cur");
            draft.Roles.Add("Wait", "busy.ani");
            StoredTheme existing = await Task.Run(() => library.FindDuplicate(draft));
            if (existing == null) await Save(draft);
            else { SelectTheme(existing); Notice("皮肤库中已有相同的示例指针。"); }
        }
        catch (Exception error) { Notice(error.Message, "error"); }
        finally { SetBusy(false, null); }
    }

    private async Task Save(ThemeDraft draft)
    {
        StoredTheme saved = await Task.Run(() => library.Save(draft));
        themes = await Task.Run(() => library.List());
        SelectTheme(saved);
        string fallback = draft.Notes.LastOrDefault(note => note.Contains("Windows 无法加载"));
        Notice(fallback ?? "已保存到皮肤库，打开皮肤后移入卡片即可试用。");
    }

    private async Task<bool> SystemAction(string action, int requestedSize, StoredTheme target = null, bool automatic = false)
    {
        if (!canWriteWindows)
        {
            Notice("隔离测试库仅用于验证界面和皮肤读取。");
            return false;
        }
        StoredTheme requested = target ?? selected;
        if (action == "Apply" && requested == null) return false;
        SetBusy(true, action);
        var timer = System.Diagnostics.Stopwatch.StartNew();
        string title = action == "Apply" ? "正在应用到 Windows" : "正在恢复 Windows 指针";
        if (!automatic) Post(new { type = "progress", open = true, title, percent = 2, stage = "正在准备指针文件…" });
        bool applied = false;
        bool savedMapping = false;
        Action<int, string> progress = (percent, stage) =>
        {
            if (closed.IsCancellationRequested) return;
            try { BeginInvoke(new Action(() => Post(new { type = "progress", open = true, title, percent, stage = GetProgressStage(stage) }))); }
            catch (InvalidOperationException) { }
        };
        try
        {
            if (!automatic && action == "Apply" && editSession != null && editSession.Theme == requested && editSession.Dirty)
            {
                ThemeDraft draft = editSession.Draft;
                StoredTheme before = requested;
                requested = await Task.Run(() => library.Save(draft, before));
                themes = await Task.Run(() => library.List());
                editSession = null;
                SelectTheme(requested);
                savedMapping = true;
                Post(new { type = "mappingCommitted", previous = before.Id, selected = requested.Id });
            }
            string manifest = action == "Apply" ? library.ManifestPath(requested) : null;
            WindowsCursorResult result = await Task.Run(() =>
            {
                WindowsCursorResult response = WindowsCursorBackend.Run(action, manifest, requestedSize, automatic ? null : progress);
                LogOperation(action, response.ExitCode, timer.ElapsedMilliseconds);
                return response;
            });
            if (result.ExitCode != 0) Notice(result.ErrorMessage + (savedMapping ? " 映射已保存，可以重试应用。" : ""), "error");
            else if (action == "Apply")
            {
                applied = true;
                dirtySize = false;
                bool allDefault = requested.Roles.Count == 0;
                active = allDefault ? null : requested.Id;
                family = allDefault ? null : requested.FamilyId;
                if (requestedSize > 0) size = requestedSize;
                system = "Windows 当前：" + (allDefault ? "Windows 默认" : requested.Name);
                windowsScheme = null;
                PublishSystemStatus();
                string warning = null;
                if (target == null && skinPreferences.For(requested).Size != requestedSize)
                {
                    try
                    {
                        skinPreferences.Save(requested, size: requestedSize);
                        Post(new { type = "skinPreference", theme = requested.Id, preferences = skinPreferences.For(requested), field = "size" });
                    }
                    catch (Exception error) { warning = "已应用到 Windows，但未能记住大小。" + error.Message; }
                }
                Notice(warning ?? (automatic ? "已随机切换到「" + requested.Name + "」。" :
                    "已应用「" + requested.Name + "」 · " + requested.Roles.Count + " 个自定义、" + (15 - requested.Roles.Count) + " 个默认"),
                    warning == null ? "" : "error", undo: true);
            }
            else if (action == "Undo") Notice("已撤销上次系统变更。");
            else if (action == "Reset") Notice("已恢复 Windows 默认。", undo: true);
            else Notice(result.Output.Contains("No interrupted") ? "没有中断的操作。" : "已完成恢复检查。");
        }
        catch (Exception error) { Notice(error.Message, "error"); }
        finally
        {
            if (!automatic) Post(new { type = "progress", open = false });
            SetBusy(false, null);
            if (!automatic && action == "Apply") Post(new { type = "applyResult", applied, selected = requested.Id });
            await CheckSystem();
        }
        return applied;
    }

    private async Task<string> ChooseDuplicate()
    {
        duplicateKey = Guid.NewGuid().ToString("N");
        duplicateAnswer = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        Post(new { type = "chooseDuplicate", key = duplicateKey });
        try { return await duplicateAnswer.Task; }
        finally { duplicateKey = null; duplicateAnswer = null; }
    }

    private static string[] GetPaths(Dictionary<string, object> input)
    {
        if (!input.TryGetValue("paths", out object raw) || !(raw is IList list) || list.Count > 512) return new string[0];
        return list.Cast<object>().OfType<string>().Where(path => path.Length > 0 && Path.IsPathRooted(path)).ToArray();
    }

    private async Task ApplyShortcut(string action)
    {
        if (action != "previous" && action != "next" && action != "reset") return;
        if (ready.Task.Status != TaskStatus.RanToCompletion || RotationBlocked() || checking)
        { Notice("请完成当前操作后再使用快捷键。"); return; }
        await CheckSystem();
        if (RotationBlocked() || systemKind == null || systemKind == "Interrupted")
        { Notice("请完成当前操作后再使用快捷键。"); return; }
        if (action == "reset") { await SystemAction("Reset", 0); return; }
        var available = RefreshEligible().OrderByDescending(theme => skinPreferences.For(theme).Favorite).ToList();
        int index = available.FindIndex(theme => theme.FamilyId == family);
        if (available.Count == 0 || (available.Count == 1 && index == 0))
        { Notice("没有其他可切换的皮肤。"); return; }
        if (index < 0) index = action == "next" ? 0 : available.Count - 1;
        else index = (index + (action == "next" ? 1 : -1) + available.Count) % available.Count;
        var target = available[index];
        await SystemAction("Apply", skinPreferences.For(target).Size, target);
    }

    private async Task ApplyRandom(bool manual, bool selectedPool)
    {
        if (ready.Task.Status != TaskStatus.RanToCompletion || RotationBlocked())
        {
            Post(new { type = "randomResult", result = "blocked", manual });
            return;
        }

        if (checking)
        {
            Post(new { type = "randomResult", result = "blocked", manual });
            return;
        }
        await CheckSystem();
        if (RotationBlocked() || systemKind == null || systemKind == "Interrupted")
        {
            Post(new { type = "randomResult", result = "blocked", manual });
            return;
        }
        var eligible = RefreshEligible().Where(theme => !selectedPool || skinPreferences.For(theme).InPool).ToArray();
        var candidates = eligible.Where(theme => theme.FamilyId != family).ToArray();
        if (eligible.Length < 2 || candidates.Length == 0)
        {
            Post(new { type = "randomResult", result = "insufficient", manual });
            return;
        }
        var target = candidates[random.Next(candidates.Length)];
        bool switched = await SystemAction("Apply", skinPreferences.For(target).Size, target, automatic: true);
        Post(new { type = "randomResult", result = switched ? "applied" : "failed", manual });
    }

    private bool RotationBlocked()
    {
        return busy || editSession != null || dirtySize || importPicker != null;
    }

    private void LogOperation(string name, int status, long milliseconds)
    {
        try
        {
            if (File.Exists(logFile) && new FileInfo(logFile).Length >= 5 * 1024 * 1024 - 128) File.Delete(logFile);
            File.AppendAllText(logFile, DateTime.UtcNow.ToString("O") + " " + name + " exit=" + status + " ms=" + milliseconds + Environment.NewLine);
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    private static string GetProgressStage(string stage)
    {
        switch (stage)
        {
            case "preflight": return "正在核对皮肤和指针大小…";
            case "prepared": return "已保存应用前的设置…";
            case "writing": return "正在写入 Windows 指针设置…";
            case "reload": return "正在由 Windows 重新加载指针…";
            case "reading": return "正在核对设置读回结果…";
            case "recovering": return "正在恢复应用前的指针…";
            default: return "已核对 Windows 设置。";
        }
    }

    private async Task CheckSystem()
    {
        if (checking || busy) { checkAgain = true; return; }
        checking = true;
        try
        {
            do
            {
                checkAgain = false;
                var result = await Task.Run(() => WindowsCursorBackend.Run("DesktopStatus"));
                if (!busy && !closed.IsCancellationRequested)
                {
                    var state = result.ExitCode == 0 ? json.Deserialize<Dictionary<string, object>>(result.Output) : null;
                    string kind = state == null ? null : Get(state, "Kind");
                    systemKind = kind;
                    active = kind == "Applied" ? Get(state, "ThemeId") : null;
                    family = kind == "Applied" ? Get(state, "FamilyId") : null;
                    object value;
                    if (state != null && state.TryGetValue("PointerSize", out value) && value is int) size = (int)value;
                    ReadCurrentWindowsScheme(state, kind);
                    system = "Windows 当前：" + (windowsScheme?.Name ?? (kind == "Applied" ? Get(state, "Name") :
                        kind == "Default" ? "Windows 默认" : kind == "Interrupted" ? "等待恢复" : "无法读取"));
                    PublishSystemStatus();
                    if (canWriteWindows && kind == "Interrupted" && !recoveryProbed)
                    {
                        recoveryProbed = true;
                        BeginInvoke(new Action(async () => { if (!busy && !closed.IsCancellationRequested) await SystemAction("Recover", 0); }));
                    }
                }
            } while (checkAgain && !busy && !closed.IsCancellationRequested);
        }
        catch (Exception error)
        {
            systemKind = null;
            if (!closed.IsCancellationRequested) Notice("无法读取 Windows 方案。" + error.Message, "error");
        }
        finally { checking = false; }
    }
}
