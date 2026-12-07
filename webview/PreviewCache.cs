using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

internal sealed class PreviewCache
{
    private const long DiskLimit = 64L * 1024 * 1024;
    private const long MemoryLimit = 20L * 1024 * 1024;
    private const int EntryLimit = 7 * 1024 * 1024;
    private readonly string root;
    private readonly object cacheLock = new object();
    private readonly Dictionary<string, CacheEntry> memory = new Dictionary<string, CacheEntry>(StringComparer.Ordinal);
    private long size;
    private int writes;
    private sealed class CacheEntry { public CursorArtwork.Preview Data; public long Bytes; public long Use; }

    public PreviewCache(string root) { this.root = root; }

    public CursorArtwork.Preview Get(string path, bool animate, out bool hit, int dpi = 100, int pixels = 0)
    {
        var file = new FileInfo(path);
        string identity = Regex.IsMatch(file.Name, @"\A[a-f0-9]{64}\.(cur|ani)\z") ? file.Name : file.FullName + ":" + file.LastWriteTimeUtc.Ticks;
        string key;
        using (var sha = SHA256.Create()) key = BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes("art-v4:" + identity + ":" + file.Length + ":" + animate + ":" + dpi + ":" + pixels))).Replace("-", "");
        string onDisk = Path.Combine(root, key + ".json");
        var serializer = new JavaScriptSerializer { MaxJsonLength = EntryLimit };
        lock (cacheLock)
        {
            CacheEntry cached;
            if (memory.TryGetValue(key, out cached)) { cached.Use = Environment.TickCount; hit = true; return cached.Data; }
            try
            {
                var entry = new FileInfo(onDisk);
                if (entry.Exists && entry.Length <= EntryLimit && (entry.Attributes & FileAttributes.ReparsePoint) == 0)
                {
                    string payload = File.ReadAllText(onDisk);
                    CursorArtwork.Preview value = serializer.Deserialize<CursorArtwork.Preview>(payload);
                    if (value != null && value.frames != null && value.frames.Length > 0 && value.steps != null && value.delays != null)
                    {
                        Remember(key, value, payload.Length * 2L);
                        hit = true;
                        return value;
                    }
                }
            }
            catch (Exception error) when (error is IOException || error is UnauthorizedAccessException || error is ArgumentException || error is InvalidOperationException) { }
        }
        CursorArtwork.Preview generated = CursorArtwork.Read(path, animate, dpi, pixels);
        hit = false;
        lock (cacheLock)
        {
            try
            {
                string payload = serializer.Serialize(generated);
                Remember(key, generated, payload.Length * 2L);
                Directory.CreateDirectory(root);
                if ((File.GetAttributes(root) & FileAttributes.ReparsePoint) != 0) return generated;
                string temporary = onDisk + "." + Guid.NewGuid().ToString("N") + ".tmp";
                try
                {
                    File.WriteAllText(temporary, payload);
                    if (!File.Exists(onDisk)) File.Move(temporary, onDisk);
                }
                finally { if (File.Exists(temporary)) File.Delete(temporary); }
                if (++writes % 8 == 1) PruneDisk();
            }
            catch (Exception error) when (error is IOException || error is UnauthorizedAccessException || error is InvalidOperationException) { }
        }
        return generated;
    }

    private void Remember(string key, CursorArtwork.Preview data, long bytes)
    {
        if (bytes > MemoryLimit || memory.ContainsKey(key)) return;
        while (size + bytes > MemoryLimit && memory.Count > 0)
        {
            var oldest = memory.OrderBy(item => item.Value.Use).First();
            memory.Remove(oldest.Key);
            size -= oldest.Value.Bytes;
        }
        memory.Add(key, new CacheEntry { Data = data, Bytes = bytes, Use = Environment.TickCount });
        size += bytes;
    }

    private void PruneDisk()
    {
        FileInfo[] files = new DirectoryInfo(root).EnumerateFiles("*.json").OrderBy(file => file.LastWriteTimeUtc).ToArray();
        long total = files.Sum(file => file.Length);
        foreach (FileInfo file in files)
        {
            if (total <= DiskLimit) return;
            long length = file.Length;
            if ((file.Attributes & FileAttributes.ReparsePoint) != 0) continue;
            file.Delete();
            total -= length;
        }
    }
}
