using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading.Tasks;

internal sealed partial class WebWindow
{
    private sealed class MappingSession
    {
        internal string Key = Guid.NewGuid().ToString("N");
        internal readonly ThemeDraft Draft;
        internal readonly StoredTheme Theme;
        internal readonly StoredTheme Baseline;
        internal readonly TaskCompletionSource<bool> Confirmed;
        internal readonly Dictionary<string, string> Original;
        internal readonly HashSet<string> Replacements = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        internal string PreviewVersion;
        internal CursorRole SingleRole;
        internal int AssetCountOnOpen;
        internal bool Dirty, Open = true, Uploading;

        internal MappingSession(ThemeDraft draft, StoredTheme theme, StoredTheme baseline = null)
        {
            Draft = draft;
            Theme = theme;
            Baseline = baseline;
            Original = new Dictionary<string, string>(draft.Roles);
            if (theme == null) Confirmed = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        }

        internal string[] Assets() { return Draft.References.Keys.Concat(Draft.Files.Keys).ToArray(); }
    }

    private MappingSession editSession, importSession;
    private bool dirtySize, closeApproved;

    private void OpenMapping(StoredTheme theme, string role)
    {
        CursorRole single = CursorRole.All.FirstOrDefault(item => item.Id == role);
        if (role != null && single == null) return;
        if (editSession != null && (editSession.Theme.Id != theme.Id || editSession.Open)) return;
        editSession = editSession ?? new MappingSession(library.BeginEdit(theme), theme, library.OriginalTheme(theme));
        editSession.Key = Guid.NewGuid().ToString("N");
        editSession.SingleRole = single;
        editSession.Open = true;
        editSession.AssetCountOnOpen = editSession.Assets().Length;
        if (selected?.Id != theme.Id) SelectTheme(theme, true);
        PostMapping(editSession);
    }

    private async Task<bool> ConfirmImportMapping(ThemeDraft draft)
    {
        importSession = new MappingSession(draft, null);
        PostMapping(importSession);
        try { return await importSession.Confirmed.Task; }
        finally { importSession = null; }
    }

    private void PostMapping(MappingSession session)
    {
        string[] assets = session.Assets();
        Post(new { type = "mapping", key = session.Key, name = session.Draft.Name, theme = session.Theme?.Id, assets, single = session.SingleRole?.Id,
            note = session.Draft.Notes.FirstOrDefault(),
            roles = CursorRole.All.Where(role => session.SingleRole == null || session.SingleRole == role).Select(role => new { id = role.Id, title = role.Label,
                defaultAnimated = defaults.ContainsKey(role.Id) && defaults[role.Id].EndsWith(".ani", StringComparison.OrdinalIgnoreCase),
                asset = session.Draft.Roles.ContainsKey(role.Id) ? Array.IndexOf(assets, session.Draft.Roles[role.Id]) : -1 }).ToArray() });
    }

    private MappingSession CurrentMapping(Dictionary<string, object> input)
    {
        var session = importSession ?? editSession;
        return session != null && session.Open && session.Key == Get(input, "key") ? session : null;
    }

    private void SubmitMapping(Dictionary<string, object> input)
    {
        var session = CurrentMapping(input);
        if (session == null || session.Uploading) return;
        string[] assets = session.Assets();
        if (session.SingleRole != null)
        {
            object replacement;
            if (!input.TryGetValue("asset", out replacement) || !(replacement is int) ||
                (int)replacement < 0 || (int)replacement >= assets.Length) return;
            string file = assets[(int)replacement];
            if ((int)replacement >= session.AssetCountOnOpen) session.Replacements.Add(file);
            session.Draft.Roles[session.SingleRole.Id] = file;
            foreach (string unused in assets.Skip(session.AssetCountOnOpen).Where(item => item != file))
                session.Draft.Files.Remove(unused);
            KeepMappingDraft(session);
            return;
        }
        object choices;
        var indexes = input.TryGetValue("roles", out choices) && choices is IList ? ((IList)choices).Cast<object>().ToArray() : new object[0];
        if (indexes.Length != CursorRole.All.Length || indexes.Any(index => !(index is int) || (int)index < -1 || (int)index >= assets.Length)) return;
        if (session.Confirmed != null && indexes.All(index => (int)index < 0))
        { MappingError(session, "请至少给一个角色分配指针文件。"); return; }
        if (session.Confirmed != null)
        {
            string name = (Get(input, "name") ?? "").Trim();
            if (name.Length < 1 || name.Length > 100 || name.Any(Char.IsControl))
            { MappingError(session, "请输入 1 到 100 字的皮肤名称。"); return; }
            session.Draft.Name = name;
        }
        session.Draft.Roles.Clear();
        for (int row = 0; row < indexes.Length; row++)
            if ((int)indexes[row] >= 0) session.Draft.Roles.Add(CursorRole.All[row].Id, assets[(int)indexes[row]]);
        session.Open = false;
        if (session.Confirmed != null)
        {
            Post(new { type = "mappingFinished", key = session.Key, dirty = false });
            session.Confirmed.TrySetResult(true);
        }
        else KeepMappingDraft(session);
    }

    private void ResetRole(string role)
    {
        if (selected == null || !CursorRole.All.Any(item => item.Id == role) ||
            (editSession != null && (editSession.Open || editSession.Theme.Id != selected.Id))) return;
        var session = editSession ?? new MappingSession(library.BeginEdit(selected), selected, library.OriginalTheme(selected));
        library.RestoreOriginalRole(session.Draft, selected, session.Baseline, role);
        editSession = session;
        KeepMappingDraft(session, role);
    }

    private void KeepMappingDraft(MappingSession session, string reset = null)
    {
        session.Open = false;
        foreach (string file in session.Replacements.Except(session.Draft.Roles.Values, StringComparer.OrdinalIgnoreCase).ToArray())
        {
            session.Replacements.Remove(file);
            session.Draft.Files.Remove(file);
        }
        session.Dirty = session.Draft.Roles.Count != session.Original.Count ||
            session.Draft.Roles.Any(pair => !session.Original.ContainsKey(pair.Key) || session.Original[pair.Key] != pair.Value)
            || session.Draft.Files.Count > 0;
        session.PreviewVersion = Guid.NewGuid().ToString("N");
        Post(new { type = "mappingFinished", key = session.Key, theme = session.Theme.Id, dirty = session.Dirty,
            version = session.PreviewVersion, reset,
            changes = session.Draft.Roles.Keys.Concat(session.Original.Keys).Distinct().Where(role =>
            {
                string old, current;
                session.Original.TryGetValue(role, out old);
                session.Draft.Roles.TryGetValue(role, out current);
                return old != current;
            }).Select(role =>
            {
                string file;
                session.Draft.Roles.TryGetValue(role, out file);
                string reference = null;
                bool canRestore = session.Baseline != null &&
                    (file != null && !session.Draft.References.TryGetValue(file, out reference) ||
                        reference != DesktopLibrary.MappedAsset(session.Baseline, role)) && role != reset;
                return new { id = role, file, canRestore, preview = file != null || defaults.ContainsKey(role),
                    animated = file != null && file.EndsWith(".ani", StringComparison.OrdinalIgnoreCase) };
            }).ToArray() });
        if (!session.Dirty) editSession = null;
    }

    private void CancelMapping(Dictionary<string, object> input)
    {
        var session = CurrentMapping(input);
        if (session == null || session.Uploading) return;
        session.Open = false;
        if (session.Confirmed != null) session.Confirmed.TrySetResult(false);
        else
        {
            foreach (string added in session.Assets().Skip(session.AssetCountOnOpen)) session.Draft.Files.Remove(added);
            if (!session.Dirty) editSession = null;
        }
        Post(new { type = "mappingCancelled", key = session.Key });
    }

    private void MappingError(MappingSession session, string message)
    { Post(new { type = "mappingError", key = session.Key, message }); }

    private async Task UploadMapping(Dictionary<string, object> input, string[] paths)
    {
        var session = CurrentMapping(input);
        if (session == null || session.Uploading || paths.Length == 0) return;
        session.Uploading = true;
        try
        {
            if (session.SingleRole != null && paths.Length != 1) throw new InvalidDataException("请为这个角色选择一个 CUR 或 ANI 文件。");
            if (paths.Length > 512 || paths.Any(path => !Path.GetExtension(path).Equals(".cur", StringComparison.OrdinalIgnoreCase) &&
                !Path.GetExtension(path).Equals(".ani", StringComparison.OrdinalIgnoreCase)))
                throw new InvalidDataException("请选择最多 512 个 CUR 或 ANI 文件。");
            var addition = await Task.Run(() => library.Read(paths, closed.Token));
            if (!session.Open) return;
            var used = new HashSet<string>(session.Assets(), StringComparer.OrdinalIgnoreCase);
            if (addition.Files.Count + used.Count > 512 ||
                session.Draft.Files.Values.Sum(bytes => (long)bytes.Length) + addition.Files.Values.Sum(bytes => (long)bytes.Length) > 100L * 1024 * 1024)
                throw new InvalidDataException("指针文件超过 512 项或 100 MiB。");
            var names = new List<string>();
            foreach (var asset in addition.Files)
            {
                string name = asset.Key;
                for (int suffix = 2; !used.Add(name); suffix++)
                    name = Path.GetFileNameWithoutExtension(asset.Key) + " (" + suffix + ")" + Path.GetExtension(asset.Key);
                session.Draft.Files.Add(name, asset.Value);
                names.Add(name);
            }
            Post(new { type = "mappingAssets", key = session.Key, names, note = addition.Notes.FirstOrDefault() });
        }
        catch (Exception error) { MappingError(session, error.Message); }
        finally { session.Uploading = false; }
    }
}
