using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class CursorStudioNative
{
    private const uint ImageCursor = 2;
    private const uint LoadFromFile = 0x10;
    private const uint SetCursors = 0x0057;
    // Windows 11 uses a separate setting for the live size, distinct from reloading a cursor scheme.
    private const uint GetCursorBaseSizeAction = 0x2028;
    private const uint SetCursorBaseSizeAction = 0x2029;
    private const uint NotifyChange = 0x0002;
    private const uint SettingChanged = 0x001A;

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr LoadImageW(IntPtr module, string path, uint type,
        int width, int height, uint flags);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool DestroyCursor(IntPtr cursor);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool SystemParametersInfoW(uint action, uint parameter, IntPtr data, uint flags);

    [DllImport("user32.dll", EntryPoint = "SystemParametersInfoW", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetSystemParameter(uint action, uint parameter, out int data, uint flags);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool SendNotifyMessageW(IntPtr window, uint message, IntPtr parameter, string setting);

    public static IntPtr LoadCursorHandle(string path, int width = 0, int height = 0)
    {
        IntPtr cursor = LoadImageW(IntPtr.Zero, path, ImageCursor, width, height, LoadFromFile);
        if (cursor == IntPtr.Zero)
            throw new Win32Exception(Marshal.GetLastWin32Error(), "LoadImageW failed: " + path);
        return cursor;
    }

    public static void ReleaseCursorHandle(IntPtr cursor)
    {
        if (cursor != IntPtr.Zero) DestroyCursor(cursor);
    }

    public static void ValidateFile(string path)
    {
        ReleaseCursorHandle(LoadCursorHandle(path));
    }

    public static void Reload()
    {
        if (!SystemParametersInfoW(SetCursors, 0, IntPtr.Zero, 0))
            throw new Win32Exception(Marshal.GetLastWin32Error(), "SPI_SETCURSORS failed");
    }

    public static int TryGetLiveBaseSize()
    {
        int pixels;
        return GetSystemParameter(GetCursorBaseSizeAction, 0, out pixels, 0) && pixels > 0 ? pixels : 0;
    }

    public static void SetLiveBaseSize(int pixels)
    {
        if (pixels < 32 || pixels > 256) throw new ArgumentOutOfRangeException("pixels");
        // The transaction owns persistence and separately checks the registry; this call updates the session.
        if (!SystemParametersInfoW(SetCursorBaseSizeAction, 0, new IntPtr(pixels), NotifyChange))
            throw new Win32Exception(Marshal.GetLastWin32Error(), "Windows 无法刷新当前会话的指针大小。");
        int applied = TryGetLiveBaseSize();
        if (applied != pixels) throw new InvalidOperationException("Windows 指针大小未生效（请求 " + pixels + "，读回 " + applied + " 像素）。");
        var broadcast = new IntPtr(0xffff);
        SendNotifyMessageW(broadcast, SettingChanged, IntPtr.Zero, @"Control Panel\Cursors");
        SendNotifyMessageW(broadcast, SettingChanged, IntPtr.Zero, @"Software\Microsoft\Accessibility");
    }
}
