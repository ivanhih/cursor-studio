using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Microsoft.Win32;

internal static class PortableInstaller
{
    private const string Version = "0.5.7";
    private const string PackageFolder = "CursorStudio-WebView2-v0.5.7/";
    private const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\CursorStudio";
    private const string SetupName = "CursorStudio-Setup.exe";
    private const string AppName = "CursorStudio-Desktop.exe";
    private static readonly HashSet<string> Payload = new HashSet<string>(StringComparer.Ordinal) {
        AppName, "Microsoft.Web.WebView2.Core.dll", "Microsoft.Web.WebView2.WinForms.dll", "WebView2Loader.dll",
        "WebView2-LICENSE.txt", "web/index.html", "web/app.js", "web/style.css",
        "web/startup.css", "web/mascot.png"
    };
    private static string InstallRoot { get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "CursorStudio"); } }
    private static string Shortcut { get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "Cursor Studio.lnk"); } }

    [STAThread]
    private static int Main(string[] args)
    {
        Application.EnableVisualStyles();
        try
        {
            if (args.Length == 2 && args[0] == "--finish-uninstall")
            {
                int prior;
                if (Int32.TryParse(args[1], out prior) && prior > 0)
                {
                    try { using (Process process = Process.GetProcessById(prior)) if (!process.WaitForExit(5000)) throw new IOException("卸载程序仍在运行。"); }
                    catch (ArgumentException) { }
                }
                RemoveProgram(InstallRoot, true);
                if (File.Exists(Shortcut)) File.Delete(Shortcut);
                Registry.CurrentUser.DeleteSubKeyTree(UninstallKey, false);
                MessageBox.Show("程序已卸载。皮肤库和 Windows 恢复记录仍可使用。", "Cursor Studio", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return 0;
            }
            if (args.Length == 1 && args[0] == "--uninstall")
            {
                if (MessageBox.Show("卸载 Cursor Studio？皮肤库和当前 Windows 指针会保留。", "卸载 Cursor Studio", MessageBoxButtons.OKCancel,
                    MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.OK) return 0;
                string temporary = Path.Combine(Path.GetTempPath(), "CursorStudio-uninstall-" + Guid.NewGuid().ToString("N") + ".exe");
                File.Copy(Assembly.GetExecutingAssembly().Location, temporary, false);
                using (Process self = Process.GetCurrentProcess()) Process.Start(new ProcessStartInfo(temporary, "--finish-uninstall " + self.Id) { UseShellExecute = false });
                return 0;
            }
            if (MessageBox.Show("将 Cursor Studio 安装到当前账号，并建立开始菜单入口。", "安装 Cursor Studio", MessageBoxButtons.OKCancel,
                MessageBoxIcon.Question, MessageBoxDefaultButton.Button1) != DialogResult.OK) return 0;
            if (!HasWebViewRuntime())
            {
                if (MessageBox.Show("检测到缺少 Microsoft Edge WebView2 Runtime。打开微软的官方下载页面？", "缺少运行库",
                    MessageBoxButtons.YesNo, MessageBoxIcon.Information) == DialogResult.Yes)
                    Process.Start(new ProcessStartInfo("https://developer.microsoft.com/microsoft-edge/webview2/#download-section") { UseShellExecute = true });
                return 1;
            }
            string exe = InstallFiles(InstallRoot);
            string setup = Path.Combine(InstallRoot, SetupName);
            File.Copy(Assembly.GetExecutingAssembly().Location, setup, true);
            AddShortcut(exe);
            using (RegistryKey key = Registry.CurrentUser.CreateSubKey(UninstallKey))
            {
                key.SetValue("DisplayName", "Cursor Studio");
                key.SetValue("DisplayVersion", Version);
                key.SetValue("InstallLocation", InstallRoot);
                key.SetValue("DisplayIcon", exe);
                key.SetValue("UninstallString", "\"" + setup + "\" --uninstall");
                key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
            }
            Process.Start(new ProcessStartInfo(exe) { UseShellExecute = false });
            return 0;
        }
        catch (Exception error)
        {
            MessageBox.Show(error.Message, "Cursor Studio 安装程序", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    private static string InstallFiles(string root)
    {
        CheckRoot(root);
        Directory.CreateDirectory(root);
        string final = Path.Combine(root, "app-" + Version);
        string stage = Path.Combine(root, ".stage-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(stage);
        try
        {
            var extracted = new HashSet<string>(StringComparer.Ordinal);
            using (Stream payload = Assembly.GetExecutingAssembly().GetManifestResourceStream("CursorStudio.Payload.zip"))
            using (var zip = new ZipArchive(payload, ZipArchiveMode.Read))
                foreach (ZipArchiveEntry item in zip.Entries)
                {
                    if (item.FullName == PackageFolder || item.FullName == PackageFolder + "web/") continue;
                    if (!item.FullName.StartsWith(PackageFolder, StringComparison.Ordinal)) throw new InvalidDataException("安装包有未知目录。");
                    string name = item.FullName.Substring(PackageFolder.Length);
                    if (!Payload.Contains(name) || !extracted.Add(name) || item.Length <= 0 || item.Length > 16 * 1024 * 1024)
                        throw new InvalidDataException("安装包文件无效：" + name);
                    string target = Path.Combine(stage, name.Replace('/', Path.DirectorySeparatorChar));
                    Directory.CreateDirectory(Path.GetDirectoryName(target));
                    using (Stream input = item.Open())
                    using (var output = new FileStream(target, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                    {
                        input.CopyTo(output);
                        if (output.Length != item.Length) throw new InvalidDataException("安装包文件被截断。");
                        output.Flush(true);
                    }
                }
            if (!extracted.SetEquals(Payload)) throw new InvalidDataException("安装包缺少运行文件。");
            if (Directory.Exists(final))
            {
                CheckRoot(final);
                string backup = Path.Combine(root, ".backup-" + Guid.NewGuid().ToString("N"));
                Directory.Move(final, backup);
                try { Directory.Move(stage, final); }
                catch { Directory.Move(backup, final); throw; }
                TryRemoveVersion(backup);
            }
            else Directory.Move(stage, final);
            return Path.Combine(final, AppName);
        }
        finally { TryRemoveVersion(stage); }
    }

    private static void CheckRoot(string path)
    {
        if (Directory.Exists(path) && (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0) throw new IOException("安装目录不能是链接。");
    }

    private static bool HasWebViewRuntime()
    {
        const string product = @"Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
        foreach (RegistryHive hive in new[] { RegistryHive.CurrentUser, RegistryHive.LocalMachine })
        using (RegistryKey view = RegistryKey.OpenBaseKey(hive, RegistryView.Registry32))
        using (RegistryKey runtime = view.OpenSubKey(product))
        {
            System.Version version;
            if (runtime != null && System.Version.TryParse(runtime.GetValue("pv") as string, out version) && version.Major > 0) return true;
        }
        return false;
    }

    private static void TryRemoveVersion(string folder)
    {
        if (!Directory.Exists(folder)) return;
        try
        {
            CheckRoot(folder);
            string web = Path.Combine(folder, "web");
            CheckRoot(web);
            foreach (string file in Payload)
            {
                string path = Path.Combine(folder, file.Replace('/', Path.DirectorySeparatorChar));
                if (File.Exists(path)) File.Delete(path);
            }
            if (Directory.Exists(web)) Directory.Delete(web, false);
            Directory.Delete(folder, false);
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    private static void RemoveProgram(string root, bool removeSetup)
    {
        CheckRoot(root);
        if (!Directory.Exists(root)) return;
        foreach (string folder in Directory.EnumerateDirectories(root, "app-*")) TryRemoveVersion(folder);
        if (Directory.GetDirectories(root, "app-*").Length > 0) throw new IOException("请关闭 Cursor Studio，确认安装目录没有其它文件，再重试卸载。");
        if (removeSetup)
        {
            string installer = Path.Combine(root, SetupName);
            if (File.Exists(installer)) File.Delete(installer);
        }
        if (Directory.GetFileSystemEntries(root).Length == 0) Directory.Delete(root, false);
    }

    private static void AddShortcut(string executable)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(Shortcut));
        Type shellType = Type.GetTypeFromProgID("WScript.Shell", true);
        object shell = Activator.CreateInstance(shellType);
        try
        {
            object link = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { Shortcut });
            try
            {
                Type type = link.GetType();
                type.InvokeMember("TargetPath", BindingFlags.SetProperty, null, link, new object[] { executable });
                type.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, link, new object[] { Path.GetDirectoryName(executable) });
                type.InvokeMember("Save", BindingFlags.InvokeMethod, null, link, null);
            }
            finally { Marshal.ReleaseComObject(link); }
        }
        finally { Marshal.ReleaseComObject(shell); }
    }
}
