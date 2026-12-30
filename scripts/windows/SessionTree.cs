using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Windows.Forms;

// Compile with the Windows .NET Framework compiler. The tray only owns the
// server it started. Neither a port scan nor a saved PID is needed.
internal sealed class SessionTree : ApplicationContext
{
    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    [STAThread]
    private static int Main(string[] args)
    {
        string key = @"Local\SessionTree." + WindowsIdentity.GetCurrent().User.Value;
        return Run(args, key, icon => icon.Visible = true, OpenInBrowser);
    }

    internal static int Run(string[] args, string key, Action<NotifyIcon> showIcon, Action<string> showPage)
    {
        bool background = Array.IndexOf(args, StartupShortcut.BackgroundArgument) >= 0;
        try
        {
            if (Array.IndexOf(args, "--exit") >= 0)
            {
                EventWaitHandle stop;
                if (EventWaitHandle.TryOpenExisting(key + ".Stop", out stop))
                    using (stop) stop.Set();
                return 0;
            }
            bool first;
            // Publish Stop before Open identifies this tray as the owner. A
            // request received during WinForms initialization stays signalled.
            using (var stop = new EventWaitHandle(false, EventResetMode.AutoReset, key + ".Stop"))
            using (var open = new EventWaitHandle(false, EventResetMode.AutoReset, key + ".Open", out first))
            {
                if (!first)
                {
                    if (!background) open.Set();
                    return 0;
                }
                SetProcessDPIAware();
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                while (!stop.WaitOne(0))
                {
                    using (var app = new SessionTree(showPage))
                    {
                        app.Start(open, stop, !background, showIcon);
                        Application.Run(app);
                        if (!app.stopping || !app.pending) break;
                        // A manual launch arrived while the previous service
                        // drained. Its listener and outstanding work are gone.
                        background = false;
                    }
                }
            }
            return 0;
        }
        catch (Exception ex)
        {
            MessageBox.Show(ex.Message, "SessionTree 启动失败", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    private readonly WindowsFormsSynchronizationContext ui = new WindowsFormsSynchronizationContext();
    private readonly NotifyIcon tray = new NotifyIcon();
    private readonly Icon icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
    private TrayMenu menu;
    private readonly Process server = new Process();
    private readonly Action<string> showPage;
    private RegisteredWaitHandle reopen, stop;
    private bool pending, stopping;
    private string address;

    private SessionTree(Action<string> showPage)
    {
        this.showPage = showPage;
    }

    private void Start(EventWaitHandle showEvent, EventWaitHandle stopEvent, bool openOnStart, Action<NotifyIcon> showIcon)
    {
        string dir = AppDomain.CurrentDomain.BaseDirectory;
        string node = File.ReadAllText(Path.Combine(dir, "node.path")).Trim();
        if (!Path.IsPathRooted(node) || !File.Exists(node) || !File.Exists(Path.Combine(dir, "server.mjs")))
            throw new FileNotFoundException("找不到 Node.js 或网页服务。请重新构建并安装 SessionTree。");

        pending = openOnStart;
        var startup = new StartupShortcut(Environment.GetFolderPath(Environment.SpecialFolder.Startup,
            Environment.SpecialFolderOption.DoNotVerify), Application.ExecutablePath);
        menu = new TrayMenu(startup, Open, delegate {
            try { Clipboard.SetText(address); }
            catch (Exception) { MessageBox.Show(address, "请手动复制网页地址"); }
        }, Stop);
        tray.Icon = icon;
        tray.Text = "SessionTree · 启动中";
        tray.ContextMenuStrip = menu;
        tray.MouseDoubleClick += (sender, e) => { if (e.Button == MouseButtons.Left) Open(); };
        showIcon(tray);

        server.StartInfo = new ProcessStartInfo(node, "server.mjs --tray") {
            WorkingDirectory = dir, UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8
        };
        server.EnableRaisingEvents = true;
        server.OutputDataReceived += (sender, e) => {
            int port;
            if (e.Data != null && e.Data.StartsWith("READY ", StringComparison.Ordinal) &&
                int.TryParse(e.Data.Substring(6), out port) && port > 0 && port <= 65535)
                ui.Post(_ => Ready(port), null);
        };
        var errors = new StringBuilder();
        server.ErrorDataReceived += (sender, e) => {
            if (e.Data != null && errors.Length < 1024) errors.AppendLine(e.Data);
        };
        server.Exited += delegate {
            ui.Post(_ => {
                server.WaitForExit();
                tray.Visible = false;
                if (!stopping || server.ExitCode != 0)
                    MessageBox.Show("网页服务已停止。\r\n" + errors, "SessionTree", MessageBoxButtons.OK, MessageBoxIcon.Error);
                ExitThread();
            }, null);
        };
        server.Start();
        server.BeginOutputReadLine();
        server.BeginErrorReadLine();
        reopen = ThreadPool.RegisterWaitForSingleObject(showEvent, (o, t) => ui.Post(_ => Open(), null),
                                                       null, Timeout.Infinite, false);
        stop = ThreadPool.RegisterWaitForSingleObject(stopEvent, (o, t) => ui.Post(_ => Stop(), null),
                                                     null, Timeout.Infinite, false);
    }

    private void Ready(int port)
    {
        if (stopping || server.HasExited || address != null) return;
        address = "http://127.0.0.1:" + port + "/";
        tray.Text = "SessionTree · 127.0.0.1:" + port;
        menu.SetStatus("127.0.0.1:" + port, false);
        if (pending) Open();
    }

    private void Open()
    {
        if (stopping)
        {
            pending = true;
            ShowExitStatus();
            return;
        }
        if (server.HasExited) return;
        if (address == null) { pending = true; return; }
        pending = false;
        showPage(address);
    }

    private static void OpenInBrowser(string address)
    {
        try { Process.Start(new ProcessStartInfo(address) { UseShellExecute = true }); }
        catch (Exception) { MessageBox.Show(address, "请在浏览器中打开 SessionTree"); }
    }

    private void ShowExitStatus()
    {
        tray.Text = pending ? "SessionTree · 任务完成后重新打开" : "SessionTree · 正在退出，等待任务完成";
        menu.SetStatus(null, true, pending);
    }

    private void Stop()
    {
        pending = false;
        ShowExitStatus();
        if (stopping) return;
        stopping = true;
        // EOF stops new connections. Keep the tray until outstanding work finishes.
        if (!server.HasExited) server.StandardInput.Close();
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            if (reopen != null) reopen.Unregister(null);
            if (stop != null) stop.Unregister(null);
            tray.Visible = false;
            tray.Dispose();
            if (menu != null) menu.Dispose();
            icon.Dispose();
            server.Dispose();
            ui.Dispose();
        }
        base.Dispose(disposing);
    }
}
