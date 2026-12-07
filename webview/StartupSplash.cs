using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Reflection;
using System.Windows.Forms;

internal sealed class StartupSplash : Control
{
    private readonly Timer animation = new Timer { Interval = 32 };
    private readonly Stopwatch time = Stopwatch.StartNew();
    private readonly Bitmap mascot;
    private readonly bool animate = SystemInformation.IsMenuAnimationEnabled;

    internal StartupSplash()
    {
        Dock = DockStyle.Fill;
        AccessibleName = "正在加载 Cursor Studio";
        AccessibleRole = AccessibleRole.StaticText;
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("mascot.png"))
        using (var image = Image.FromStream(stream))
            mascot = new Bitmap(image);
        animation.Tick += (sender, args) => Invalidate();
    }

    protected override void OnVisibleChanged(EventArgs args)
    {
        base.OnVisibleChanged(args);
        animation.Enabled = Visible && animate;
    }

    protected override void OnPaint(PaintEventArgs args)
    {
        var surface = args.Graphics;
        if (ClientSize.Width == 0 || ClientSize.Height == 0) return;
        var begin = SystemInformation.HighContrast ? SystemColors.Window : Color.FromArgb(225, 229, 253);
        var end = SystemInformation.HighContrast ? SystemColors.Window : Color.FromArgb(224, 244, 242);
        using (var background = new LinearGradientBrush(ClientRectangle, begin, end, 42f))
            surface.FillRectangle(background, ClientRectangle);
        float scale = surface.DpiX / 96f;
        float edge = 107 * scale, center = Width / 2f, top = Height / 2f - 78 * scale;
        double phase = time.Elapsed.TotalSeconds * 4.6;
        float bob = animate ? (float)Math.Sin(phase) * 4 * scale : 0;
        surface.InterpolationMode = InterpolationMode.HighQualityBicubic;
        surface.SmoothingMode = SmoothingMode.AntiAlias;
        surface.DrawImage(mascot, center - edge / 2, top + bob, edge, edge);
        using (var font = new Font("Microsoft YaHei UI", 11))
        using (var brush = new SolidBrush(SystemInformation.HighContrast ? SystemColors.WindowText : Color.FromArgb(46, 43, 81)))
        using (var format = new StringFormat { Alignment = StringAlignment.Center })
            surface.DrawString("正在加载皮肤库", font, brush, center, top + 125 * scale, format);
        for (int dot = 0; dot < 3; dot++)
        {
            int alpha = animate ? 105 + (int)(145 * (1 + Math.Sin(phase - dot * 1.4)) / 2) : 190;
            using (var brush = new SolidBrush(SystemInformation.HighContrast ? SystemColors.WindowText : Color.FromArgb(alpha, 95, 75, 199)))
                surface.FillEllipse(brush, center + (dot - 1) * 14 * scale - 3 * scale, top + 158 * scale, 6 * scale, 6 * scale);
        }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) { animation.Dispose(); mascot.Dispose(); }
        base.Dispose(disposing);
    }
}
