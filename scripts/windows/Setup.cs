using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;

// Only the tray and web app are installed. Agent plugins are separate opt-ins.
internal static class Setup
{
    private static string Local(string zh, string en)
    {
        return CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh" ? zh : en;
    }

    [STAThread]
    private static int Main()
    {
        Application.EnableVisualStyles();
        string title = "SessionTree " + FileVersionInfo.GetVersionInfo(Application.ExecutablePath).ProductVersion;
        string prompt = Local(
            "为当前用户安装 SessionTree 托盘和本地网页，并在桌面和开始菜单创建快捷方式？\n\n更新前请先从托盘退出。Codex 和 Antigravity 插件可单独安装。",
            "Install the SessionTree tray and local web app for this user and add desktop and Start menu shortcuts?\n\nExit the tray before updating. Codex and Antigravity plugins are available separately.");
        if (MessageBox.Show(prompt, title, MessageBoxButtons.OKCancel, MessageBoxIcon.Information) != DialogResult.OK)
            return 0;

        using (var form = new Form {
            Text = title, StartPosition = FormStartPosition.CenterScreen,
            FormBorderStyle = FormBorderStyle.FixedDialog, ControlBox = false,
            Width = 390, Height = 125, Padding = new Padding(18)
        })
        {
            form.Controls.Add(new ProgressBar { Dock = DockStyle.Bottom, Style = ProgressBarStyle.Marquee });
            form.Controls.Add(new Label { Dock = DockStyle.Top, Text = Local("正在安装 SessionTree…", "Installing SessionTree…") });
            form.Shown += async delegate {
                try {
                    await Task.Run((Action)Install);
                    form.DialogResult = DialogResult.OK;
                }
                catch (Exception e) {
                    MessageBox.Show(form, e.Message, title, MessageBoxButtons.OK, MessageBoxIcon.Error);
                    form.DialogResult = DialogResult.Abort;
                }
            };
            if (form.ShowDialog() != DialogResult.OK) return 1;
        }
        string done = Local("安装完成。现在打开问题树？", "Installed. Open SessionTree now?");
        if (MessageBox.Show(done, title, MessageBoxButtons.YesNo, MessageBoxIcon.Information) == DialogResult.Yes)
            Process.Start(Path.Combine(Environment.GetEnvironmentVariable("LOCALAPPDATA"), "SessionTree", "app", "SessionTree.exe"));
        return 0;
    }

    private static void Install()
    {
        string root = Path.Combine(Environment.GetEnvironmentVariable("LOCALAPPDATA"), "SessionTree");
        string stage = Path.Combine(root, "setup-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(stage);
        try {
            using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
            using (var zip = new ZipArchive(stream, ZipArchiveMode.Read))
                zip.ExtractToDirectory(stage);

            var info = new ProcessStartInfo(Path.Combine(stage, "dist", "web", "node.exe"),
                "scripts/install-windows-tray.mjs --bundled") {
                WorkingDirectory = stage, UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardError = true, StandardErrorEncoding = Encoding.UTF8
            };
            using (var job = Process.Start(info)) {
                string error = job.StandardError.ReadToEnd();
                job.WaitForExit();
                if (job.ExitCode != 0)
                    throw new IOException(Local("安装失败。", "Installation failed.") + "\n" + error.Trim());
            }
        }
        finally {
            try { Directory.Delete(stage, true); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }
}
