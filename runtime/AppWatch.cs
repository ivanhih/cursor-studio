using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

internal static class AppWatch
{
    private const uint ProcessQueryLimitedInformation = 0x1000;
    private static readonly object OutputLock = new object();
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    private static volatile bool running = true;

    private delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr hwnd, StringBuilder buffer, int maxCount);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hwnd, StringBuilder buffer, int maxCount);

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hwnd);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint access, bool inherit, uint processId);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder exeName, ref uint size);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr handle);

    private static void WriteLine(object payload)
    {
        lock (OutputLock)
        {
            Console.WriteLine(Json.Serialize(payload));
            Console.Out.Flush();
        }
    }

    private static string ResolveExeName(uint pid)
    {
        if (pid == 0) return "";
        IntPtr handle = OpenProcess(ProcessQueryLimitedInformation, false, pid);
        if (handle != IntPtr.Zero)
        {
            try
            {
                var buffer = new StringBuilder(1024);
                uint size = (uint)buffer.Capacity;
                if (QueryFullProcessImageName(handle, 0, buffer, ref size) && size > 0)
                {
                    return Path.GetFileName(buffer.ToString());
                }
            }
            finally
            {
                CloseHandle(handle);
            }
        }
        try
        {
            using (Process proc = Process.GetProcessById((int)pid))
            {
                return proc.ProcessName + ".exe";
            }
        }
        catch
        {
            return "";
        }
    }

    private static string ReadWindowText(IntPtr hwnd)
    {
        var sb = new StringBuilder(256);
        int len = GetWindowText(hwnd, sb, sb.Capacity);
        return len > 0 ? sb.ToString().Trim() : "";
    }

    private static string ReadClassName(IntPtr hwnd)
    {
        var sb = new StringBuilder(128);
        int len = GetClassName(hwnd, sb, sb.Capacity);
        return len > 0 ? sb.ToString() : "";
    }

    private static void ListRunningApps()
    {
        var seen = new Dictionary<string, Dictionary<string, object>>(StringComparer.OrdinalIgnoreCase);
        EnumWindows(delegate(IntPtr hwnd, IntPtr lParam)
        {
            if (!IsWindowVisible(hwnd)) return true;
            string title = ReadWindowText(hwnd);
            if (string.IsNullOrEmpty(title)) return true;
            uint pid;
            GetWindowThreadProcessId(hwnd, out pid);
            if (pid == 0) return true;
            string exe = ResolveExeName(pid);
            if (string.IsNullOrEmpty(exe)) return true;
            string process = Path.GetFileNameWithoutExtension(exe);
            if (string.Equals(process, "TextInputHost", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(process, "ApplicationFrameHost", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(process, "CursorStudio", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(process, "electron", StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }
            if (!seen.ContainsKey(exe))
            {
                var item = new Dictionary<string, object>();
                item["process"] = process.ToLowerInvariant();
                item["exe"] = exe;
                item["title"] = title.Length > 80 ? title.Substring(0, 80) : title;
                seen[exe] = item;
            }
            return true;
        }, IntPtr.Zero);

        var list = new List<Dictionary<string, object>>(seen.Values);
        list.Sort(delegate(Dictionary<string, object> a, Dictionary<string, object> b)
        {
            return string.Compare((string)a["exe"], (string)b["exe"], StringComparison.OrdinalIgnoreCase);
        });
        WriteLine(new { type = "runningApps", apps = list });
    }

    private static void ReadCommands()
    {
        try
        {
            string line;
            while ((line = Console.ReadLine()) != null)
            {
                if (line.IndexOf("listApps", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    ListRunningApps();
                }
            }
        }
        catch { }
        finally
        {
            running = false;
        }
    }

    public static void Main()
    {
        Console.InputEncoding = new UTF8Encoding(false);
        Console.OutputEncoding = new UTF8Encoding(false);

        var reader = new Thread(ReadCommands);
        reader.IsBackground = true;
        reader.Start();

        string lastKey = null;
        while (running)
        {
            try
            {
                IntPtr hwnd = GetForegroundWindow();
                if (hwnd != IntPtr.Zero)
                {
                    string className = ReadClassName(hwnd);
                    bool isDesktop = string.Equals(className, "Progman", StringComparison.OrdinalIgnoreCase) ||
                                     string.Equals(className, "WorkerW", StringComparison.OrdinalIgnoreCase);
                    uint pid;
                    GetWindowThreadProcessId(hwnd, out pid);
                    string exe = ResolveExeName(pid);
                    string process = string.IsNullOrEmpty(exe) ? "" : Path.GetFileNameWithoutExtension(exe).ToLowerInvariant();
                    string title = ReadWindowText(hwnd);
                    if (title.Length > 100) title = title.Substring(0, 100);
                    string key = (isDesktop ? "desktop:" : "app:") + process + "|" + exe;
                    if (!string.Equals(key, lastKey, StringComparison.OrdinalIgnoreCase))
                    {
                        lastKey = key;
                        WriteLine(new { type = "foreground", process = process, exe = exe, title = title, isDesktop = isDesktop });
                    }
                }
            }
            catch { }
            Thread.Sleep(500);
        }
    }
}
