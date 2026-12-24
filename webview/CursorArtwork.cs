using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Drawing.Drawing2D;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;

internal static class CursorArtwork
{
    [StructLayout(LayoutKind.Sequential)]
    private struct IconInfo
    {
        [MarshalAs(UnmanagedType.Bool)] public bool Icon;
        public uint X, Y;
        public IntPtr Mask, Color;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct BitmapInfo
    {
        public int Type, Width, Height, WidthBytes;
        public ushort Planes, BitsPixel;
        public IntPtr Bits;
    }

    [DllImport("user32.dll")] private static extern bool GetIconInfo(IntPtr cursor, out IconInfo info);
    [DllImport("gdi32.dll", EntryPoint = "GetObjectW")] private static extern int GetBitmap(IntPtr image, int count, out BitmapInfo bitmap);
    [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr handle);
    [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr CreateIconFromResourceEx(byte[] resource,
        uint length, bool icon, uint version, int width, int height, uint flags);
    [DllImport("user32.dll")] private static extern bool DrawIconEx(IntPtr dc, int x, int y, IntPtr cursor,
        int width, int height, int frame, IntPtr brush, int flags);

    internal sealed class Preview
    {
        public int w { get; set; }
        public int h { get; set; }
        public double x { get; set; }
        public double y { get; set; }
        public string[] frames { get; set; }
        public string[] invert { get; set; }
        public int[] steps { get; set; }
        public int[] delays { get; set; }
        public bool pixelated { get; set; }
    }

    private sealed class ImageVariant
    {
        public int Width, Height, X, Y, Offset, Length;
        public int Edge { get { return Math.Max(Width, Height); } }
    }

    public static Preview Read(string path, bool animate, int scalePercent = 100, int requestedPixels = 0)
    {
        int targetEdge = Math.Max(16, Math.Min(256, requestedPixels > 0 ? requestedPixels : (int)Math.Round(32 * scalePercent / 100.0)));
        string extension = Path.GetExtension(path);
        try
        {
            if (new FileInfo(path).Length > CursorFileValidation.MaxFileBytes) throw new InvalidDataException("光标资源超过 8 MiB。");
            byte[] bytes = File.ReadAllBytes(path);
            return ReadBytes(bytes, extension, animate, targetEdge);
        }
        catch (InvalidDataException) when (!animate && IsWindowsCursor(path))
        {
            return ReadWindowsStatic(path, targetEdge);
        }
    }

    internal static Preview ReadBytes(byte[] bytes, string extension, bool animate, int targetEdge)
    {
        CursorFileValidation.NormalizeAniRiffLength(bytes, extension);
        CursorFileValidation.Validate(bytes, extension);
        if (extension.Equals(".ani", StringComparison.OrdinalIgnoreCase)) return ReadAniArtwork(bytes, animate, targetEdge);
        ImageVariant variant = SelectImageDirectory(bytes, 0, targetEdge);
        return RenderVariants(bytes, new[] { variant }, new[] { 0 }, new[] { 6 }, targetEdge);
    }

    private static bool IsWindowsCursor(string path)
    {
        string windows = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "Cursors") + Path.DirectorySeparatorChar;
        return Path.GetFullPath(path).StartsWith(windows, StringComparison.OrdinalIgnoreCase);
    }

    private static Preview ReadWindowsStatic(string path, int targetEdge)
    {
        IntPtr cursor = CursorStudioNative.LoadCursorHandle(path);
        try
        {
            IconInfo info;
            if (!GetIconInfo(cursor, out info)) throw new InvalidDataException("读取光标热点失败。");
            try
            {
                BitmapInfo dimensions;
                IntPtr bitmap = info.Color == IntPtr.Zero ? info.Mask : info.Color;
                if (GetBitmap(bitmap, Marshal.SizeOf(typeof(BitmapInfo)), out dimensions) == 0)
                    throw new InvalidDataException("读取光标预览尺寸失败。");
                int width = dimensions.Width;
                int height = info.Color == IntPtr.Zero ? dimensions.Height / 2 : dimensions.Height;
                if (width <= 0 || height <= 0) throw new InvalidDataException("光标预览尺寸无效。");
                int nativeEdge = Math.Max(width, height);
                double scale = Math.Min(1, 256.0 / nativeEdge);
                var preview = new Preview { w = Math.Max(1, (int)Math.Round(width * scale)), h = Math.Max(1, (int)Math.Round(height * scale)),
                    x = info.X * scale, y = info.Y * scale, pixelated = nativeEdge < targetEdge && nativeEdge <= 64,
                    steps = new[] { 0 }, delays = new[] { 100 } };
                string mask;
                preview.frames = new[] { Render(cursor, width, height, preview.w, preview.h, 0, 0, width, height, out mask) };
                if (mask != null) preview.invert = new[] { mask };
                return preview;
            }
            finally
            {
                if (info.Mask != IntPtr.Zero) DeleteObject(info.Mask);
                if (info.Color != IntPtr.Zero) DeleteObject(info.Color);
            }
        }
        finally { CursorStudioNative.ReleaseCursorHandle(cursor); }
    }

    private static Preview ReadAniArtwork(byte[] bytes, bool animate, int targetEdge)
    {
        var frames = new List<ImageVariant>();
        int[] timeline = null, delays = null;
        int normalRate = 6;
        using (var reader = new BinaryReader(new MemoryStream(bytes), Encoding.ASCII))
        {
            for (int group = 12; group < bytes.Length;)
            {
                reader.BaseStream.Position = group;
                string tag = Tag(reader);
                int length = reader.ReadInt32();
                int end = group + 8 + length;
                if (tag == "anih") normalRate = Math.Max(1, BitConverter.ToInt32(bytes, group + 8 + 28));
                else if (tag == "seq ") timeline = Enumerable.Range(0, length / 4).Select(index => reader.ReadInt32()).ToArray();
                else if (tag == "rate") delays = Enumerable.Range(0, length / 4).Select(index => Math.Max(1, reader.ReadInt32())).ToArray();
                else if (tag == "LIST" && length >= 4 && Tag(reader) == "fram")
                    for (int entry = group + 12; entry < end;)
                    {
                        reader.BaseStream.Position = entry;
                        string entryTag = Tag(reader);
                        int entryLength = reader.ReadInt32();
                        if (entryTag == "icon") frames.Add(SelectImageDirectory(bytes, entry + 8, targetEdge));
                        entry += 8 + entryLength + (entryLength & 1);
                    }
                group = end + (length & 1);
            }
        }
        if (timeline == null) timeline = Enumerable.Range(0, frames.Count).ToArray();
        if (delays == null) delays = Enumerable.Repeat(normalRate, timeline.Length).ToArray();
        if (!animate) { timeline = new[] { timeline[0] }; delays = new[] { delays[0] }; }
        return RenderVariants(bytes, frames, timeline, delays, targetEdge);
    }

    private static string Tag(BinaryReader reader) { return Encoding.ASCII.GetString(reader.ReadBytes(4)); }

    private static ImageVariant SelectImageDirectory(byte[] bytes, int start, int targetEdge)
    {
        int type = BitConverter.ToUInt16(bytes, start + 2), count = BitConverter.ToUInt16(bytes, start + 4);
        ImageVariant largest = null, adequate = null;
        for (int index = 0; index < count; index++)
        {
            int entry = start + 6 + index * 16;
            int width = bytes[entry] == 0 ? 256 : bytes[entry], height = bytes[entry + 1] == 0 ? 256 : bytes[entry + 1];
            var variant = new ImageVariant { Width = width, Height = height,
                X = type == 2 ? BitConverter.ToUInt16(bytes, entry + 4) : width / 2,
                Y = type == 2 ? BitConverter.ToUInt16(bytes, entry + 6) : height / 2,
                Offset = start + (int)BitConverter.ToUInt32(bytes, entry + 12), Length = (int)BitConverter.ToUInt32(bytes, entry + 8) };
            if (largest == null || variant.Edge > largest.Edge) largest = variant;
            if (variant.Edge >= targetEdge && (adequate == null || variant.Edge < adequate.Edge)) adequate = variant;
        }
        return adequate ?? largest;
    }

    private static Preview RenderVariants(byte[] bytes, IList<ImageVariant> variants, int[] steps, int[] jiffies, int targetEdge)
    {
        int[] indices = steps.Distinct().ToArray();
        int pivotX = indices.Max(index => variants[index].X), pivotY = indices.Max(index => variants[index].Y);
        int width = pivotX + indices.Max(index => variants[index].Width - variants[index].X);
        int height = pivotY + indices.Max(index => variants[index].Height - variants[index].Y);
        // Keep true source pixels within the animated preview budget and align frames by their authored hotspot.
        int maxPixels = (int)Math.Sqrt(1150000.0 / indices.Length);
        double scale = Math.Min(1, Math.Min(256, maxPixels) / (double)Math.Max(width, height));
        var preview = new Preview { w = Math.Max(1, (int)Math.Round(width * scale)), h = Math.Max(1, (int)Math.Round(height * scale)),
            x = pivotX * scale, y = pivotY * scale, pixelated = Math.Max(width, height) < targetEdge && Math.Max(width, height) <= 64,
            delays = jiffies.Select(value => Math.Max(16, (int)Math.Round(Math.Min(value, 3600) * 1000.0 / 60))).ToArray() };
        var frames = new List<string>();
        var inverted = new List<string>();
        var byIndex = new Dictionary<int, int>();
        foreach (int index in indices)
        {
            ImageVariant frame = variants[index];
            byte[] resource = new byte[frame.Length + 4];
            // RT_CURSOR starts with two little-endian hotspot WORDs, followed by the selected bitmap resource.
            resource[0] = (byte)frame.X; resource[1] = (byte)(frame.X >> 8);
            resource[2] = (byte)frame.Y; resource[3] = (byte)(frame.Y >> 8);
            Buffer.BlockCopy(bytes, frame.Offset, resource, 4, frame.Length);
            IntPtr cursor = CreateIconFromResourceEx(resource, (uint)resource.Length, false, 0x00030000, frame.Width, frame.Height, 0);
            if (cursor == IntPtr.Zero) throw new InvalidDataException("Windows 无法解码选中的指针原始帧。");
            try
            {
                string mask;
                byIndex.Add(index, frames.Count);
                frames.Add(Render(cursor, width, height, preview.w, preview.h, pivotX - frame.X, pivotY - frame.Y, frame.Width, frame.Height, out mask));
                inverted.Add(mask);
            }
            finally { CursorStudioNative.ReleaseCursorHandle(cursor); }
        }
        preview.frames = frames.ToArray();
        preview.steps = steps.Select(step => byIndex[step]).ToArray();
        if (inverted.Any(entry => entry != null)) preview.invert = inverted.ToArray();
        return preview;
    }

    private static Bitmap Matte(IntPtr cursor, int width, int height, int x, int y, int frameWidth, int frameHeight, Color color)
    {
        var target = new Bitmap(width, height, PixelFormat.Format32bppRgb);
        try
        {
            using (Graphics graphics = Graphics.FromImage(target))
            {
                graphics.Clear(color);
                IntPtr dc = graphics.GetHdc();
                try
                {
                    if (!DrawIconEx(dc, x, y, cursor, frameWidth, frameHeight, 0, IntPtr.Zero, 3))
                        throw new InvalidDataException("绘制光标预览失败。");
                }
                finally { graphics.ReleaseHdc(dc); }
            }
            return target;
        }
        catch { target.Dispose(); throw; }
    }

    private static byte[] Pixels(Bitmap bitmap)
    {
        var rect = new Rectangle(0, 0, bitmap.Width, bitmap.Height);
        BitmapData data = bitmap.LockBits(rect, ImageLockMode.ReadOnly, PixelFormat.Format32bppRgb);
        try
        {
            byte[] bytes = new byte[bitmap.Width * bitmap.Height * 4];
            for (int row = 0; row < bitmap.Height; row++) Marshal.Copy(IntPtr.Add(data.Scan0, row * data.Stride), bytes, row * bitmap.Width * 4, bitmap.Width * 4);
            return bytes;
        }
        finally { bitmap.UnlockBits(data); }
    }

    internal static bool DecodePixel(byte[] dark, byte[] light, int index, byte[] color, byte[] inversion)
    {
        int db = light[index] - dark[index], dg = light[index + 1] - dark[index + 1], dr = light[index + 2] - dark[index + 2];
        if (db < -10 && dg < -10 && dr < -10)
        {
            inversion[index] = inversion[index + 1] = inversion[index + 2] = 255;
            inversion[index + 3] = (byte)Math.Min(255, -(db + dg + dr) / 3);
            return true;
        }
        int median = db + dg + dr - Math.Max(db, Math.Max(dg, dr)) - Math.Min(db, Math.Min(dg, dr));
        int alpha = Math.Max(0, Math.Min(255, 255 - median));
        if (alpha == 0) return false;
        for (int component = 0; component < 3; component++)
        {
            int premultiplied = (dark[index + component] + Math.Max(0, light[index + component] - (255 - alpha)) + 1) / 2;
            color[index + component] = (byte)Math.Min(255, (premultiplied * 255 + alpha / 2) / alpha);
        }
        color[index + 3] = (byte)alpha;
        return false;
    }

    private static string Png(byte[] pixels, int width, int height, int outputWidth, int outputHeight)
    {
        using (var image = new Bitmap(width, height, PixelFormat.Format32bppArgb))
        using (var outputImage = new Bitmap(outputWidth, outputHeight, PixelFormat.Format32bppArgb))
        using (var output = new MemoryStream())
        {
            var rect = new Rectangle(0, 0, width, height);
            BitmapData data = image.LockBits(rect, ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
            try { for (int row = 0; row < height; row++) Marshal.Copy(pixels, row * width * 4, IntPtr.Add(data.Scan0, row * data.Stride), width * 4); }
            finally { image.UnlockBits(data); }
            if (width == outputWidth && height == outputHeight) image.Save(output, ImageFormat.Png);
            else
            {
                using (Graphics graphics = Graphics.FromImage(outputImage))
                using (var source = new ImageAttributes())
                {
                    source.SetWrapMode(WrapMode.TileFlipXY);
                    graphics.CompositingMode = CompositingMode.SourceCopy;
                    graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
                    graphics.PixelOffsetMode = PixelOffsetMode.HighQuality;
                    graphics.DrawImage(image, new Rectangle(0, 0, outputWidth, outputHeight), 0, 0, width, height, GraphicsUnit.Pixel, source);
                }
                outputImage.Save(output, ImageFormat.Png);
            }
            return "data:image/png;base64," + Convert.ToBase64String(output.ToArray());
        }
    }

    private static string Render(IntPtr cursor, int width, int height, int outputWidth, int outputHeight,
        int x, int y, int frameWidth, int frameHeight, out string mask)
    {
        using (Bitmap black = Matte(cursor, width, height, x, y, frameWidth, frameHeight, Color.Black))
        using (Bitmap white = Matte(cursor, width, height, x, y, frameWidth, frameHeight, Color.White))
        {
            byte[] dark = Pixels(black), light = Pixels(white);
            byte[] color = new byte[dark.Length], inversion = new byte[dark.Length];
            bool hasInversion = false;
            for (int offset = 0; offset < dark.Length; offset += 4) hasInversion |= DecodePixel(dark, light, offset, color, inversion);
            mask = hasInversion ? Png(inversion, width, height, outputWidth, outputHeight) : null;
            return Png(color, width, height, outputWidth, outputHeight);
        }
    }
}
