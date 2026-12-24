using System;
using System.IO;

internal static class CursorFileValidation
{
    public const int MaxFileBytes = 8 * 1024 * 1024;

    internal static void NormalizeAniRiffLength(byte[] bytes, string extension)
    {
        if (!extension.Equals(".ani", StringComparison.OrdinalIgnoreCase) || bytes.Length < 12 ||
            !Tag(bytes, 0, "RIFF") || !Tag(bytes, 8, "ACON") || U32(bytes, 4) != bytes.Length) return;
        // Some exporters count the eight-byte RIFF header in the stored payload length.
        int length = bytes.Length - 8;
        for (int i = 0; i < 4; i++) bytes[4 + i] = (byte)(length >> (8 * i));
    }

    public static void Validate(byte[] bytes, string extension)
    {
        Require(bytes.Length <= MaxFileBytes, "文件超过 8 MiB");
        if (extension.Equals(".ani", StringComparison.OrdinalIgnoreCase)) ValidateAnimation(bytes);
        else if (extension.Equals(".cur", StringComparison.OrdinalIgnoreCase)) ValidateImages(bytes, 0, bytes.Length, false);
        else throw new InvalidDataException("仅支持 CUR 或 ANI");
    }

    private static void ValidateImages(byte[] bytes, int start, int length, bool allowIcon)
    {
        Require(length >= 6 && U16(bytes, start) == 0, "光标文件头不完整");
        int type = U16(bytes, start + 2);
        int count = U16(bytes, start + 4);
        Require(type == 2 || (allowIcon && type == 1), "图像类型与光标格式不符");
        Require(count >= 1 && count <= 64 && 6 + 16 * count <= length, "光标图像目录无效");
        for (int index = 0; index < count; index++)
        {
            int entry = start + 6 + 16 * index;
            int width = bytes[entry] == 0 ? 256 : bytes[entry];
            int height = bytes[entry + 1] == 0 ? 256 : bytes[entry + 1];
            if (type == 2)
                Require(U16(bytes, entry + 4) < width && U16(bytes, entry + 6) < height, "光标热点超出图像");
            uint size = U32(bytes, entry + 8);
            uint offset = U32(bytes, entry + 12);
            Require(offset >= 6 + 16 * count && size >= 12 && offset + (long)size <= length, "光标图像数据越界");
            ValidateImage(bytes, start + (int)offset, (int)size, width, height);
        }
    }

    private static void ValidateImage(byte[] bytes, int start, int size, int width, int height)
    {
        uint header = U32(bytes, start);
        if (header == 0x474e5089)
        {
            Require(size >= 45 && U32(bytes, start + 4) == 0x0a1a0a0d &&
                Big32(bytes, start + 8) == 13 && Tag(bytes, start + 12, "IHDR"), "PNG 光标文件头无效");
            // Some Windows cursor packs store a larger PNG for a nominal directory size.
            uint pngWidth = Big32(bytes, start + 16), pngHeight = Big32(bytes, start + 20);
            Require(pngWidth >= width && pngWidth <= 256 && pngHeight >= height && pngHeight <= 256, "PNG 光标尺寸无效");
            int end = start + size;
            bool imageData = false;
            for (int at = start + 8; at <= end - 12;)
            {
                uint payload = Big32(bytes, at);
                Require(payload <= end - at - 12, "PNG 数据块越界");
                if (Tag(bytes, at + 4, "IDAT")) imageData = true;
                if (Tag(bytes, at + 4, "IEND"))
                {
                    Require(payload == 0 && at + 12 == end && imageData, "PNG 光标数据不完整");
                    return;
                }
                at += 12 + (int)payload;
            }
            throw new InvalidDataException("缺少 PNG 结束块");
        }

        Require((header == 12 || header == 40 || header == 52 || header == 56 || header == 108 || header == 124) && header <= size,
            "光标位图文件头无效");
        int bitmapWidth = header == 12 ? U16(bytes, start + 4) : (int)U32(bytes, start + 4);
        int bitmapHeight = header == 12 ? U16(bytes, start + 6) : (int)U32(bytes, start + 8);
        int planes = U16(bytes, start + (header == 12 ? 8 : 12));
        int bits = U16(bytes, start + (header == 12 ? 10 : 14));
        Require(bitmapWidth == width && bitmapHeight == height * 2 && planes == 1, "光标位图尺寸无效");
        Require(bits == 1 || bits == 4 || bits == 8 || bits == 16 || bits == 24 || bits == 32, "光标位图色深未知");
        uint compression = header == 12 ? 0 : U32(bytes, start + 16);
        Require(compression == 0 || ((compression == 3 || compression == 6) && (bits == 16 || bits == 32)), "光标位图压缩格式不支持");
        uint palette = header == 12 ? 0 : U32(bytes, start + 32);
        if (bits <= 8 && palette == 0) palette = (uint)(1 << bits);
        long pixels = ((width * bits + 31) / 32 * 4L) * height;
        long mask = ((width + 31) / 32 * 4L) * height;
        long extras = header == 40 && compression != 0 ? (compression == 3 ? 12 : 16) : 0;
        long dataStart = header + extras + palette * (header == 12 ? 3L : 4L);
        Require(dataStart + pixels + (bits == 32 ? 0 : mask) <= size, "光标位图像素不完整");
    }

    private static void ValidateAnimation(byte[] bytes)
    {
        Require(bytes.Length >= 12 && Tag(bytes, 0, "RIFF") && Tag(bytes, 8, "ACON") && U32(bytes, 4) == bytes.Length - 8,
            "ANI 的 RIFF 文件头或长度无效");
        uint frames = 0, steps = 0, flags = 0;
        int actualFrames = 0, sequence = -1, sequenceBytes = 0, rate = -1, rateBytes = 0;
        for (int at = 12; at < bytes.Length;)
        {
            int size = ChunkSize(bytes, at, bytes.Length);
            int data = at + 8;
            if (Tag(bytes, at, "anih"))
            {
                Require(frames == 0 && size >= 36 && U32(bytes, data) == 36, "ANI 动画头无效");
                frames = U32(bytes, data + 4);
                steps = U32(bytes, data + 8);
                flags = U32(bytes, data + 32);
                Require(frames >= 1 && frames <= 120 && steps >= 1 && steps <= 4096 && (flags & 1) != 0 &&
                    U32(bytes, data + 12) <= 256 && U32(bytes, data + 16) <= 256, "ANI 超出帧数或尺寸限制，或帧格式未知");
            }
            else if (Tag(bytes, at, "seq ")) { Require(sequence < 0, "ANI 包含重复的帧序列"); sequence = data; sequenceBytes = size; }
            else if (Tag(bytes, at, "rate")) { Require(rate < 0, "ANI 包含重复的帧速率"); rate = data; rateBytes = size; }
            else if (Tag(bytes, at, "LIST") && size >= 4 && Tag(bytes, data, "fram"))
            {
                for (int frame = data + 4; frame < data + size;)
                {
                    int frameSize = ChunkSize(bytes, frame, data + size);
                    Require(Tag(bytes, frame, "icon") && ++actualFrames <= 120, "ANI 帧类型无效或超过 120 帧");
                    ValidateImages(bytes, frame + 8, frameSize, true);
                    frame += 8 + frameSize + (frameSize & 1);
                }
            }
            at += 8 + size + (size & 1);
        }
        Require(frames > 0 && frames == actualFrames, "ANI 帧表不完整");
        if (sequence >= 0)
        {
            bool hasSequenceFlag = (flags & 2) != 0;
            Require(sequenceBytes == steps * 4 && (hasSequenceFlag || steps == frames), "ANI 帧序列长度无效");
            for (int index = 0; index < steps; index++)
            {
                uint frame = U32(bytes, sequence + index * 4);
                // An unflagged identity sequence plays the same as the implicit frame order.
                Require(frame < frames && (hasSequenceFlag || frame == index), "ANI 帧序列越界或缺少序列标志");
            }
        }
        else Require((flags & 2) == 0 && steps == frames, "ANI 缺少帧序列");
        if (rate >= 0) Require(rateBytes == steps * 4, "ANI 帧速率表长度无效");
    }

    private static int ChunkSize(byte[] bytes, int position, int end)
    {
        Require(position <= end - 8, "ANI 数据块头被截断");
        uint size = U32(bytes, position + 4);
        Require(size + (long)(size & 1) <= end - position - 8, "ANI 数据块越界");
        return (int)size;
    }

    private static int U16(byte[] bytes, int at) { return bytes[at] | bytes[at + 1] << 8; }
    private static uint U32(byte[] bytes, int at) { return (uint)U16(bytes, at) | (uint)U16(bytes, at + 2) << 16; }
    private static uint Big32(byte[] bytes, int at) { return (uint)(bytes[at] << 24 | bytes[at + 1] << 16 | bytes[at + 2] << 8 | bytes[at + 3]); }
    private static bool Tag(byte[] bytes, int at, string tag)
    {
        return bytes[at] == tag[0] && bytes[at + 1] == tag[1] && bytes[at + 2] == tag[2] && bytes[at + 3] == tag[3];
    }
    private static void Require(bool condition, string error) { if (!condition) throw new InvalidDataException(error); }
}
