using System;
using System.IO;
using System.Windows.Forms;

internal static class Program
{
    [STAThread]
    private static int Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        string sid = System.Security.Principal.WindowsIdentity.GetCurrent().User.Value;
        using (var mutex = new System.Threading.Mutex(false, @"Local\CursorStudio.Desktop." + sid))
        {
            bool locked;
            try { locked = mutex.WaitOne(0); }
            catch (System.Threading.AbandonedMutexException) { locked = true; }
            if (!locked) { MessageBox.Show("Cursor Studio 已经打开。", "Cursor Studio"); return 0; }
            try
            {
                using (var window = new WebWindow(DesktopLibrary.LocalRoot,
                    Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "CursorStudio", "webview"))) Application.Run(window);
            }
            finally { mutex.ReleaseMutex(); }
        }
        return 0;
    }
}
