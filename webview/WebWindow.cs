using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed partial class WebWindow : Form
{
    private const string Host = "cursor-studio.local";
    private const string Page = "https://" + Host + "/index.html";
    private readonly WebView2 web = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.FromArgb(246, 247, 251) };
    private readonly DesktopLibrary library;
    private readonly string profile;
    private readonly string lastSelection;
    private readonly string logFile;
    private readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 8 * 1024 * 1024, RecursionLimit = 16 };
    private readonly TaskCompletionSource<bool> ready = new TaskCompletionSource<bool>();
    private readonly CancellationTokenSource closed = new CancellationTokenSource();
    private readonly SemaphoreSlim rasterSlots = new SemaphoreSlim(2);
    private readonly SemaphoreSlim coverSlot = new SemaphoreSlim(1);
    private readonly PreviewCache cache;
    private readonly StartupSplash splash = new StartupSplash();
    private readonly System.Windows.Forms.Timer selectionTimer = new System.Windows.Forms.Timer { Interval = 180 };
    private readonly Dictionary<string, string> defaults = ReadDefaultArtwork();
    private List<StoredTheme> themes = new List<StoredTheme>();
    private StoredTheme selected;
    private string active;
    private string family;
    private string system;
    private int size = 1;
    private bool busy, checking, checkAgain;
    private bool recoveryProbed;
    private Task<List<StoredTheme>> startupLibrary;
    private CancellationTokenSource importing;

    public WebWindow(string root, string profile)
    {
        library = new DesktopLibrary(root);
        this.profile = profile;
        lastSelection = Path.Combine(Path.GetDirectoryName(profile), "last-theme.txt");
        logFile = Path.Combine(Path.GetDirectoryName(profile), "operations.log");
        cache = new PreviewCache(Path.Combine(Path.GetDirectoryName(profile), "preview-cache"));
        Text = "Cursor Studio";
        StartPosition = FormStartPosition.CenterScreen;
        AutoScaleMode = AutoScaleMode.Dpi;
        AutoScaleDimensions = new SizeF(96, 96);
        ClientSize = new Size(1180, 842);
        MinimumSize = new Size(650, 525);
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        Controls.Add(web);
        Controls.Add(splash);
        splash.BringToFront();
        selectionTimer.Tick += (sender, args) => { selectionTimer.Stop(); WriteSelection(); };
        Shown += async (sender, args) => await StartWeb();
        Activated += async (sender, args) => { if (ready.Task.Status == TaskStatus.RanToCompletion) await CheckSystem(); };
        FormClosing += (sender, args) =>
        {
            if (busy && !closeApproved) args.Cancel = true;
            else if (!closeApproved && (editSession != null || dirtySize))
            {
                args.Cancel = true;
                Post(new { type = "leaveRequested" });
            }
        };
        FormClosed += (sender, args) =>
        {
            if (selectionTimer.Enabled) WriteSelection();
            selectionTimer.Dispose();
            closed.Cancel();
        };
    }

    private async Task StartWeb()
    {
        try
        {
            string html = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "web");
            if (!File.Exists(Path.Combine(html, "index.html"))) throw new InvalidOperationException("找不到界面文件。请将 ZIP 完整解压后再打开软件。");
            startupLibrary = Task.Run(() => { var list = library.List(); library.CleanupAbandonedImports(); return list; });
            var environment = await CoreWebView2Environment.CreateAsync(null, profile);
            await web.EnsureCoreWebView2Async(environment);
            CoreWebView2 core = web.CoreWebView2;
            core.SetVirtualHostNameToFolderMapping(Host, html, CoreWebView2HostResourceAccessKind.Deny);
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.AreBrowserAcceleratorKeysEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsBuiltInErrorPageEnabled = false;
            core.NavigationStarting += (sender, args) => { args.Cancel = !IsPage(args.Uri); };
            core.NewWindowRequested += (sender, args) => args.Handled = true;
            core.PermissionRequested += (sender, args) => args.State = CoreWebView2PermissionState.Deny;
            core.DownloadStarting += (sender, args) => args.Cancel = true;
            core.WebMessageReceived += Receive;
            core.Navigate(Page);
        }
        catch (Exception error)
        {
            ready.TrySetException(error);
            web.Visible = false;
            splash.Dispose();
            var label = new Label { Dock = DockStyle.Fill, Padding = new Padding(24), Font = new Font("Microsoft YaHei UI", 11),
                Text = "无法启动 WebView2。请完整解压试用包，并确认已安装 Microsoft Edge WebView2 Runtime。\r\n\r\n" + error.Message };
            Controls.Add(label);
            label.BringToFront();
        }
    }

    private static bool IsPage(string address) { return String.Equals(address, Page, StringComparison.OrdinalIgnoreCase); }

    private void Post(object value)
    {
        if (!IsDisposed && !closed.IsCancellationRequested && web.CoreWebView2 != null)
            web.CoreWebView2.PostWebMessageAsJson(json.Serialize(value));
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
                peek = PeekSummary(theme) }).ToArray(),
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

    private async void Receive(object sender, CoreWebView2WebMessageReceivedEventArgs args)
    {
        if (!IsPage(args.Source) || args.WebMessageAsJson.Length > 4096) return;
        try
        {
            var input = json.Deserialize<Dictionary<string, object>>(args.WebMessageAsJson);
            if (input == null) return;
            switch (Get(input, "command"))
            {
                case "ready":
                    if (ready.Task.IsCompleted) return;
                    themes = await startupLibrary;
                    string last = File.Exists(lastSelection) && new FileInfo(lastSelection).Length <= 64 ? File.ReadAllText(lastSelection).Trim() : "";
                    selected = themes.Find(item => item.FamilyId == last) ?? themes.FirstOrDefault();
                    RefreshModel();
                    splash.Dispose();
                    Post(new { type = "launchFade", animate = SystemInformation.IsMenuAnimationEnabled });
                    ready.TrySetResult(true);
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
                case "drop":
                    if (!busy && args.AdditionalObjects != null)
                    {
                        string[] paths = args.AdditionalObjects.OfType<CoreWebView2File>().Select(file => file.Path).Take(513).ToArray();
                        if (paths.Length > 0 && paths.Length < 513) await Import(paths);
                        else if (paths.Length >= 513) Notice("一次导入最多 512 项。", "error");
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
                    if (CurrentMapping(input) == null) break;
                    using (var picker = new OpenFileDialog { Multiselect = CurrentMapping(input).SingleRole == null, Filter = "指针文件|*.cur;*.ani" })
                        if (picker.ShowDialog(this) == DialogResult.OK) await UploadMapping(input, picker.FileNames);
                    Post(new { type = "mappingUploadDone", key = Get(input, "key") });
                    break;
                case "mappingDrop":
                    if (args.AdditionalObjects != null)
                        await UploadMapping(input, args.AdditionalObjects.OfType<CoreWebView2File>().Select(file => file.Path).Take(513).ToArray());
                    Post(new { type = "mappingUploadDone", key = Get(input, "key") });
                    break;
                case "dirtySize":
                    object dirty;
                    dirtySize = input.TryGetValue("dirty", out dirty) && dirty is bool && (bool)dirty;
                    break;
                case "closeWindow":
                    if (!busy) { closeApproved = true; Close(); }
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
                    if (!busy && requestedLevel >= 0 && requestedLevel <= 15 && (action == "Apply" || action == "Undo" || action == "Reset" || action == "Recover"))
                        await SystemAction(action, action == "Apply" ? requestedLevel : 0);
                    break;
            }
        }
        catch (Exception error)
        {
            if (closed.IsCancellationRequested) return;
            if (!ready.Task.IsCompleted) ready.TrySetException(error);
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
        CursorArtwork.Preview asset = null;
        if (theme != null && CursorRole.All.Any(item => item.Id == role))
        {
            var slots = cover ? coverSlot : rasterSlots;
            await slots.WaitAsync(closed.Token);
            try
            {
                if (selected != null && selected.Id == themeId || cover && !animate && CoverRole(theme) == role ||
                    peek)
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
                            bool hit;
                            return path == null ? null : cache.Get(path, animate, out hit, dpi, pixels);
                        });
                    }
                }
            }
            catch (Exception error) when (error is IOException || error is InvalidDataException || error is System.ComponentModel.Win32Exception || error is ArgumentException) { }
            finally { slots.Release(); }
        }
        Post(new { type = "preview", id, asset });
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
            bool hit;
            return path == null ? null : cache.Get(path, animate, out hit, dpi, pixels);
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
                    DialogResult choice = MessageBox.Show(this, "库中已有相同的角色和文件。\r\n「是」打开已有皮肤，「否」保存副本。",
                        "皮肤已存在", MessageBoxButtons.YesNoCancel, MessageBoxIcon.Question);
                    if (choice == DialogResult.Cancel) { Notice("已取消导入。"); return; }
                    if (choice == DialogResult.Yes) { SelectTheme(existing); Notice("已选中已有皮肤。"); continue; }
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

    private async Task SystemAction(string action, int requestedSize)
    {
        StoredTheme requested = selected;
        if (action == "Apply" && requested == null) return;
        SetBusy(true, action);
        var timer = System.Diagnostics.Stopwatch.StartNew();
        string title = action == "Apply" ? "正在应用到 Windows" : "正在恢复 Windows 指针";
        Post(new { type = "progress", open = true, title, percent = 2, stage = "正在准备指针文件…" });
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
            if (action == "Apply" && editSession != null && editSession.Theme == requested && editSession.Dirty)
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
                WindowsCursorResult response = WindowsCursorBackend.Run(action, manifest, requestedSize, progress);
                LogOperation(action, response.ExitCode, timer.ElapsedMilliseconds);
                return response;
            });
            if (result.ExitCode != 0) Notice(result.Text + (savedMapping ? " 映射已保存，可以重试应用。" : ""), "error");
            else if (action == "Apply")
            {
                applied = true;
                dirtySize = false;
                bool allDefault = requested.Roles.Count == 0;
                active = allDefault ? null : requested.Id;
                family = allDefault ? null : requested.FamilyId;
                if (requestedSize > 0) size = requestedSize;
                system = "Windows 当前：" + (allDefault ? "Windows 默认" : requested.Name);
                Post(new { type = "status", active, family, system, size });
                Notice("已应用 · " + requested.Roles.Count + " 个自定义、" + (15 - requested.Roles.Count) + " 个默认", undo: true);
            }
            else if (action == "Undo") Notice("已撤销上次系统变更。");
            else if (action == "Reset") Notice("已恢复 Windows 默认。", undo: true);
            else Notice(result.Text.Contains("No interrupted") ? "没有中断的操作。" : "已完成恢复检查。");
        }
        catch (Exception error) { Notice(error.Message, "error"); }
        finally
        {
            Post(new { type = "progress", open = false });
            SetBusy(false, null);
            if (action == "Apply") Post(new { type = "applyResult", applied, selected = selected?.Id });
            await CheckSystem();
        }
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
                    var state = result.ExitCode == 0 ? json.Deserialize<Dictionary<string, object>>(result.Text) : null;
                    string kind = state == null ? null : Get(state, "Kind");
                    active = kind == "Applied" ? Get(state, "ThemeId") : null;
                    family = kind == "Applied" ? Get(state, "FamilyId") : null;
                    object value;
                    if (state != null && state.TryGetValue("PointerSize", out value) && value is int) size = (int)value;
                    system = "Windows 当前：" + (kind == "Applied" ? Get(state, "Name") : kind == "Default" ? "Windows 默认" :
                        kind == "Changed" ? "系统已更改" : kind == "Interrupted" ? "等待恢复" : kind == "External" ? "外部方案" : "无法读取");
                    Post(new { type = "status", active, family, system, size });
                    if (kind == "Interrupted" && !recoveryProbed)
                    {
                        recoveryProbed = true;
                        BeginInvoke(new Action(async () => { if (!busy && !IsDisposed) await SystemAction("Recover", 0); }));
                    }
                }
            } while (checkAgain && !busy && !closed.IsCancellationRequested);
        }
        catch (Exception error) { if (!closed.IsCancellationRequested) Notice("无法读取 Windows 方案。" + error.Message, "error"); }
        finally { checking = false; }
    }
}
