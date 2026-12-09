using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal static class DesktopUpdate
{
    private const string App = "CursorStudio.exe";
    private const string Marker = ".cursorstudio-portable";
    private const string MarkerValue = "Cursor Studio portable v1";
    private const string ArchivePrefix = "CursorStudio-Portable/app/";

    private sealed class Job
    {
        public string Mode { get; set; }
        public int Pid { get; set; }
        public string Executable { get; set; }
        public string Asset { get; set; }
        public string Sha256 { get; set; }
        public bool Restart { get; set; }
    }

    [STAThread]
    private static int Main(string[] args)
    {
        try
        {
            if (args.Length == 0)
            {
                string root = AppDomain.CurrentDomain.BaseDirectory;
                RequirePortableRoot(root);
                Start(Path.Combine(root, "app", App));
                return 0;
            }
            if (args.Length != 2 || args[0] != "--apply") return 1;
            string staging = AppDomain.CurrentDomain.BaseDirectory;
            string path = Path.GetFullPath(args[1]);
            if (!String.Equals(Path.GetDirectoryName(path), Path.GetFullPath(staging).TrimEnd(Path.DirectorySeparatorChar),
                StringComparison.OrdinalIgnoreCase) || Path.GetFileName(path) != "job.json" || new FileInfo(path).Length > 8192)
                throw new InvalidDataException("无效的更新任务。");
            var job = new JavaScriptSerializer().Deserialize<Job>(File.ReadAllText(path));
            string asset = Path.GetFullPath(job.Asset);
            string executable = Path.GetFullPath(job.Executable);
            string folder = Path.GetDirectoryName(executable);
            string extension = job.Mode == "portable" ? ".zip" : job.Mode == "setup" ? ".exe" : "";
            if (extension == "" || !Path.GetExtension(asset).Equals(extension, StringComparison.OrdinalIgnoreCase) ||
                !asset.StartsWith(staging, StringComparison.OrdinalIgnoreCase) || Path.GetFileName(executable) != App ||
                !Regex.IsMatch(job.Sha256 ?? "", "\\A[a-f0-9]{64}\\z", RegexOptions.CultureInvariant))
                throw new InvalidDataException("更新文件或应用路径无效。");
            using (var file = new FileStream(asset, FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                using (var sha = SHA256.Create())
                {
                    string hash = BitConverter.ToString(sha.ComputeHash(file)).Replace("-", "").ToLowerInvariant();
                    if (hash != job.Sha256) throw new InvalidDataException("更新文件校验失败。");
                }
                file.Position = 0;
                if (job.Mode == "portable") ApplyPortable(folder, executable, file, job.Pid, job.Restart);
                else ApplySetup(asset, executable, job.Pid, job.Restart);
            }
            return 0;
        }
        catch (Exception error)
        {
            MessageBox.Show(error.Message, "Cursor Studio · 更新失败", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return 1;
        }
    }

    private static void RequirePortableRoot(string root)
    {
        string marker = Path.Combine(root, Marker);
        if (!File.Exists(marker) || new FileInfo(marker).Length > 128 || File.ReadAllText(marker).Trim() != MarkerValue ||
            (File.GetAttributes(root) & FileAttributes.ReparsePoint) != 0)
            throw new InvalidDataException("请把 Cursor Studio 便携版完整解压到一个文件夹。");
    }

    private static void WaitForApp(int pid)
    {
        if (pid <= 0) throw new InvalidDataException("未指定正在更新的进程。");
        try
        {
            using (var previous = Process.GetProcessById(pid))
                if (!previous.WaitForExit(45000)) throw new IOException("软件尚未退出，稍后可重新尝试更新。");
        }
        catch (ArgumentException) { }
    }

    private static void Start(string executable)
    {
        using (Process process = Process.Start(new ProcessStartInfo(executable)
        {
            UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(executable)
        }))
        {
            if (process == null) throw new IOException("无法启动 Cursor Studio。");
        }
    }

    private static void ApplySetup(string installer, string executable, int pid, bool restart)
    {
        WaitForApp(pid);
        using (Process process = Process.Start(new ProcessStartInfo(installer, "/S --updated")
        {
            UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(installer)
        }))
        {
            if (process == null) throw new IOException("无法启动更新安装程序。");
            process.WaitForExit();
            if (process.ExitCode != 0) throw new IOException("更新安装程序返回错误 " + process.ExitCode.ToString(CultureInfo.InvariantCulture) + "。");
        }
        if (restart) Start(executable);
    }

    private static void ApplyPortable(string current, string executable, Stream file, int pid, bool restart)
    {
        if (Path.GetFileName(current) != "app" || (File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0)
            throw new InvalidDataException("找不到便携版的程序目录。");
        string root = Path.GetDirectoryName(current);
        RequirePortableRoot(root);
        string token = Guid.NewGuid().ToString("N");
        string replacement = Path.Combine(root, "app.next-" + token);
        string previous = Path.Combine(root, "app.previous-" + token);
        Directory.CreateDirectory(replacement);
        bool restored = false;
        try
        {
            ExtractApp(file, replacement);
            WaitForApp(pid);
            MoveWithRetry(current, previous);
            try
            {
                Directory.Move(replacement, current);
                if (restart) Start(executable);
            }
            catch
            {
                if (Directory.Exists(current)) Directory.Move(current, replacement);
                Directory.Move(previous, current);
                restored = true;
                if (restart) Start(executable);
                throw;
            }
            TryDelete(previous);
        }
        catch
        {
            if (!restored && Directory.Exists(previous))
                throw new IOException("便携版更新失败。旧版程序保留于 " + previous);
            throw;
        }
        finally { TryDelete(replacement); }
    }

    private static void MoveWithRetry(string source, string destination)
    {
        for (int attempt = 0; ; attempt++)
        {
            try { Directory.Move(source, destination); return; }
            catch (IOException) when (attempt < 39) { System.Threading.Thread.Sleep(250); }
            catch (UnauthorizedAccessException) when (attempt < 39) { System.Threading.Thread.Sleep(250); }
        }
    }

    private static void TryDelete(string path)
    {
        try { if (Directory.Exists(path)) Directory.Delete(path, true); }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    private static void ExtractApp(Stream file, string destination)
    {
        long remaining = 1200L * 1024 * 1024;
        string prefix = destination + Path.DirectorySeparatorChar;
        using (var zip = new ZipArchive(file, ZipArchiveMode.Read, true))
        {
            if (zip.Entries.Count > 2000) throw new InvalidDataException("更新包文件数量超限。");
            foreach (var entry in zip.Entries)
            {
                string name = entry.FullName.Replace('\\', '/');
                if (!name.StartsWith(ArchivePrefix, StringComparison.Ordinal) || name.EndsWith("/", StringComparison.Ordinal)) continue;
                string relative = name.Substring(ArchivePrefix.Length);
                foreach (string segment in relative.Split('/'))
                {
                    if (segment == "" || segment.EndsWith(".", StringComparison.Ordinal) || segment.EndsWith(" ", StringComparison.Ordinal) ||
                        segment.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 ||
                        Regex.IsMatch(segment, @"\A(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|\z)", RegexOptions.IgnoreCase))
                        throw new InvalidDataException("更新包中含有无效路径。");
                }
                if ((entry.ExternalAttributes & 0x400) != 0 || ((entry.ExternalAttributes >> 16) & 0xF000) == 0xA000)
                    throw new InvalidDataException("更新包中含有不支持的链接。");
                string target = Path.GetFullPath(Path.Combine(destination, relative.Replace('/', Path.DirectorySeparatorChar)));
                if (!target.StartsWith(prefix, StringComparison.OrdinalIgnoreCase) || entry.Length > remaining)
                    throw new InvalidDataException("更新包路径或大小无效。");
                remaining -= entry.Length;
                Directory.CreateDirectory(Path.GetDirectoryName(target));
                using (Stream input = entry.Open())
                using (var output = new FileStream(target, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    var buffer = new byte[65536];
                    long written = 0;
                    for (int count = input.Read(buffer, 0, buffer.Length); count > 0; count = input.Read(buffer, 0, buffer.Length))
                    {
                        written += count;
                        if (written > entry.Length) throw new InvalidDataException("更新包内容长度无效。");
                        output.Write(buffer, 0, count);
                    }
                    if (written != entry.Length) throw new InvalidDataException("更新包内容不完整。");
                }
            }
        }
        if (!File.Exists(Path.Combine(destination, App)) || !File.Exists(Path.Combine(destination, "resources", "app.asar")) ||
            !File.Exists(Path.Combine(destination, "resources", "native", "CursorStudio.Backend.exe")))
            throw new InvalidDataException("便携更新包缺少软件所需的文件。");
    }
}
