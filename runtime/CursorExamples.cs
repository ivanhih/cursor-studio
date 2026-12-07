using System;
using System.IO;
using System.Text;

internal static class CursorExamples
{
    private const int Size = 32;
    private static readonly int[] Sequence = { 0, 1, 2, 1 };
    private static readonly int[] Rates = { 6, 9, 12, 7 };

    public static byte[] Arrow()
    {
        return Cursor(2, 2, (x, y) =>
        {
            int dx = x - 2;
            int dy = y - 2;
            bool head = dx >= 0 && dy >= dx && dx <= 13 && dy <= 18;
            bool tail = dy >= 15 && dy <= 26 && dx >= (dy - 10) / 2 && dx <= (dy - 10) / 2 + 4;
            if (!head && !tail)
                return 0;
            return dx == 0 || dx == dy || dy == 18 || dy == 26
                ? 0xFF212342u : 0xFFEE44BEu;
        });
    }

    public static byte[] Busy()
    {
        return Bytes(file => Chunk(file, "RIFF", riff =>
        {
            FourCc(riff, "ACON");
            Chunk(riff, "anih", header =>
            {
                foreach (int field in new[] { 36, 3, Sequence.Length, 0, 0, 0, 0, Rates[0], 3 })
                    header.Write(field);
            });
            Chunk(riff, "rate", rate => { foreach (int duration in Rates) rate.Write(duration); });
            Chunk(riff, "seq ", seq => { foreach (int frame in Sequence) seq.Write(frame); });
            Chunk(riff, "LIST", frames =>
            {
                FourCc(frames, "fram");
                for (int frame = 0; frame < 3; frame++)
                    Chunk(frames, "icon", icon => icon.Write(BusyFrame(frame)));
            });
        }));
    }

    private static byte[] BusyFrame(int frame)
    {
        uint[] colors = { 0xFFFFD34Au, 0xFF3DE1DCu, 0xFFFF71ADu };
        int[] centersX = { 15, 24, 7 };
        int[] centersY = { 5, 20, 20 };
        return Cursor(15, 15, (x, y) =>
        {
            int radius = (x - 15) * (x - 15) + (y - 15) * (y - 15);
            int dx = x - centersX[frame];
            int dy = y - centersY[frame];
            if (dx * dx + dy * dy <= 12)
                return colors[frame];
            return radius >= 59 && radius <= 131 ? 0xFF26294Eu : 0u;
        });
    }

    private static byte[] Cursor(ushort hotspotX, ushort hotspotY, Func<int, int, uint> pixel)
    {
        byte[] dib = Bytes(image =>
        {
            const int pixelBytes = Size * Size * 4;
            const int maskStride = 4;
            image.Write(40);
            image.Write(Size);
            image.Write(Size * 2);
            image.Write((ushort)1);
            image.Write((ushort)32);
            image.Write(0);
            image.Write(pixelBytes + maskStride * Size);
            for (int field = 0; field < 4; field++) image.Write(0);

            for (int y = Size - 1; y >= 0; y--)
                for (int x = 0; x < Size; x++) image.Write(pixel(x, y));

            for (int y = Size - 1; y >= 0; y--)
            {
                byte[] mask = new byte[maskStride];
                for (int x = 0; x < Size; x++)
                    if ((pixel(x, y) >> 24) == 0) mask[x / 8] |= (byte)(0x80 >> (x % 8));
                image.Write(mask);
            }
        });

        return Bytes(file =>
        {
            file.Write((ushort)0);
            file.Write((ushort)2);
            file.Write((ushort)1);
            file.Write((byte)Size);
            file.Write((byte)Size);
            file.Write((ushort)0);
            file.Write(hotspotX);
            file.Write(hotspotY);
            file.Write(dib.Length);
            file.Write(22);
            file.Write(dib);
        });
    }

    private static void FourCc(BinaryWriter writer, string tag)
    {
        writer.Write(Encoding.ASCII.GetBytes(tag));
    }

    private static void Chunk(BinaryWriter writer, string tag, Action<BinaryWriter> write)
    {
        byte[] payload = Bytes(write);
        FourCc(writer, tag);
        writer.Write(payload.Length);
        writer.Write(payload);
        if ((payload.Length & 1) != 0) writer.Write((byte)0);
    }

    private static byte[] Bytes(Action<BinaryWriter> write)
    {
        using (var stream = new MemoryStream())
        using (var writer = new BinaryWriter(stream))
        {
            write(writer);
            writer.Flush();
            return stream.ToArray();
        }
    }
}
