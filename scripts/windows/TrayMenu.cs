using System;
using System.ComponentModel;
using System.Drawing;
using System.Windows.Forms;

internal sealed class TrayMenu : ContextMenuStrip
{
    private readonly StartupShortcut startup;
    private readonly ToolStripMenuItem status = new ToolStripMenuItem { Enabled = false, Name = "status" };
    private readonly ToolStripMenuItem open = new ToolStripMenuItem("打开问题树") { Name = "open" };
    private readonly ToolStripMenuItem copy = new ToolStripMenuItem("复制网页地址") { Name = "copy" };
    private readonly ToolStripMenuItem login = new ToolStripMenuItem("开机自启动") { Name = "startup" };
    private readonly ToolStripMenuItem exit = new ToolStripMenuItem("退出 SessionTree") { Name = "exit" };

    internal TrayMenu(StartupShortcut shortcut, Action show, Action copyUrl, Action quit)
    {
        startup = shortcut;
        RenderMode = ToolStripRenderMode.System;
        Font = SystemFonts.MenuFont;
        ShowImageMargin = false;
        ShowCheckMargin = true;
        open.Click += delegate { show(); };
        copy.Click += delegate { copyUrl(); };
        exit.Click += delegate { quit(); };
        login.AccessibleDescription = "登录后仅在后台运行，不打开网页";
        login.Click += delegate {
            try { startup.Enabled = !login.Checked; }
            catch (Exception error)
            {
                MessageBox.Show("未能更改开机自启动设置。\r\n" + error.Message,
                    "SessionTree", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
            RefreshStartup();
        };
        Items.AddRange(new ToolStripItem[] { status, new ToolStripSeparator(), open, copy, login,
                                             new ToolStripSeparator(), exit });
        SetStatus(null, false);
    }

    internal void SetStatus(string host, bool closing, bool reopen = false)
    {
        status.Text = reopen ? "后台任务完成后重新打开" : closing ? "正在退出，等待后台任务完成" :
            host == null ? "正在启动本地服务…" : "运行中 · " + host;
        open.Enabled = copy.Enabled = !closing && host != null;
        login.Enabled = !closing;
        exit.Text = reopen ? "取消重开并退出" : "退出 SessionTree";
        exit.Enabled = !closing || reopen;
    }

    private void RefreshStartup()
    {
        try
        {
            login.Checked = startup.Enabled;
            login.Text = "开机自启动";
        }
        catch (Exception)
        {
            login.Checked = false;
            login.Text = "开机自启动（读取失败，点击重试）";
        }
    }

    protected override void OnOpening(CancelEventArgs e)
    {
        RefreshStartup();
        base.OnOpening(e);
    }
}
