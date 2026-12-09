using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Security.Principal;
using System.Windows.Forms;

internal static class Program
{
    [STAThread]
    private static void Main(string[] args)
    {
        string dataDirectory = args.Length == 1 ? Path.GetFullPath(args[0]) : Path.GetDirectoryName(DesktopLibrary.LocalRoot);
        Directory.CreateDirectory(dataDirectory);
        Console.InputEncoding = Console.OutputEncoding = new UTF8Encoding(false);
        bool managedLibrary = String.Equals(dataDirectory, Path.GetDirectoryName(DesktopLibrary.LocalRoot), StringComparison.OrdinalIgnoreCase);
        string lockName = managedLibrary ? @"Local\CursorStudio.Desktop." + WindowsIdentity.GetCurrent().User.Value : null;
        using (var desktop = new Mutex(false, lockName))
        {
            bool locked;
            try { locked = desktop.WaitOne(0); }
            catch (AbandonedMutexException) { locked = true; }
            if (!locked)
            {
                Console.WriteLine("{\"type\":\"launchProblem\",\"message\":\"请先退出正在运行的旧版 Cursor Studio。\"}");
                return;
            }
            try { Run(dataDirectory); }
            finally { desktop.ReleaseMutex(); }
        }
    }

    private static void Run(string dataDirectory)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        var dispatcher = new WindowsFormsSynchronizationContext();
        SynchronizationContext.SetSynchronizationContext(dispatcher);
        using (var lifetime = new ApplicationContext())
        using (var backend = new WebWindow(Path.Combine(dataDirectory, "library"), dataDirectory, dispatcher, Console.WriteLine))
        {
            Task.Run(() => ReadMessages(backend, dispatcher, lifetime));
            Application.Run(lifetime);
        }
    }

    private static void ReadMessages(WebWindow backend, SynchronizationContext dispatcher, ApplicationContext lifetime)
    {
        try
        {
            for (string line = Console.ReadLine(); line != null; line = Console.ReadLine())
            {
                string message = line;
                dispatcher.Post(async ignored => await backend.Receive(message), null);
            }
        }
        catch (IOException) { }
        finally { dispatcher.Post(ignored => lifetime.ExitThread(), null); }
    }
}
