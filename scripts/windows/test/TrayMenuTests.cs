using System;
using System.ComponentModel;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Windows.Forms;

// Compiled and run in a temporary workspace. Never use the real Startup folder.
internal static class TrayMenuTests
{
    private static void Check(bool ok, string message)
    {
        if (!ok) throw new Exception(message);
    }

    private static void OpenMenu(TrayMenu menu)
    {
        typeof(TrayMenu).GetMethod("OnOpening", BindingFlags.NonPublic | BindingFlags.Instance)
            .Invoke(menu, new object[] { new CancelEventArgs() });
        menu.PerformLayout();
    }

    private static void Render(TrayMenu menu, string name)
    {
        using (var bitmap = new Bitmap(menu.Width, menu.Height))
        {
            menu.DrawToBitmap(bitmap, new Rectangle(Point.Empty, bitmap.Size));
            bitmap.Save(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, name + ".png"));
        }
    }

    [STAThread]
    private static int Main(string[] args)
    {
        // Exercise the actual WinForms message loop using a per-test event
        // namespace. Never display a notification icon or launch a browser.
        if (args.Length > 0)
        {
            string key = @"Local\SessionTree.Test." + Guid.Parse(args[0]);
            return SessionTree.Run(args, key, icon => {
                var status = icon.ContextMenuStrip.Items["status"];
                status.TextChanged += delegate { File.AppendAllText("status.log", status.Text + "\n"); };
            }, url => File.AppendAllText("opens.log", url + "\n"));
        }
        try { ExerciseMenu(); return 0; }
        catch (Exception error) { Console.Error.WriteLine(error); return 1; }
    }

    private static void ExerciseMenu()
    {
        Application.EnableVisualStyles();
        string dir = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "临时 Startup " + Guid.NewGuid());
        string link = Path.Combine(dir, "SessionTree.lnk");
        var startup = new StartupShortcut(dir, Application.ExecutablePath);
        int opened = 0, copied = 0, exited = 0;
        using (var menu = new TrayMenu(startup, () => opened++, () => copied++, () => exited++))
        {
            OpenMenu(menu);
            var toggle = (ToolStripMenuItem)menu.Items["startup"];
            Check(menu.RenderMode == ToolStripRenderMode.System && menu.ShowCheckMargin && !menu.ShowImageMargin,
                  "Use the Windows system renderer and a native check mark.");
            Check(!toggle.Checked && !File.Exists(link), "Opening the menu must not opt in.");
            Check(!menu.Items["open"].Enabled && !menu.Items["copy"].Enabled, "Actions must wait until ready.");
            menu.SetStatus("127.0.0.1:3721", false);
            Check(menu.Items["status"].Text.Contains("127.0.0.1:3721"), "Display the actual service address.");
            Render(menu, "off");
            menu.Items["open"].PerformClick();
            menu.Items["copy"].PerformClick();
            Check(opened == 1 && copied == 1, "Open and copy actions");

            // Exercise COM before invoking the click handler so a broken host
            // fails the test without opening the interactive error dialog.
            startup.Enabled = true;
            Check(File.Exists(link), "Cannot find test shortcut at " + link);
            Check(startup.Enabled, "Cannot read test shortcut");
            OpenMenu(menu);
            Check(toggle.Checked, "Reopening must re-read the shortcut.");
            dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell", true));
            dynamic saved = shell.CreateShortcut(link);
            Check(saved.Arguments == "--background", "Login must not open a page.");
            string executable = Path.GetFullPath(Application.ExecutablePath);
            Check(String.Equals((string)saved.TargetPath, executable, StringComparison.OrdinalIgnoreCase), "Login target");
            Check(String.Equals((string)saved.WorkingDirectory, Path.GetDirectoryName(executable),
                                StringComparison.OrdinalIgnoreCase), "Login directory");
            toggle.PerformClick();
            Check(!toggle.Checked && !File.Exists(link), "Disable login");
            toggle.PerformClick();
            Check(toggle.Checked && startup.Enabled && opened == 1, "Enable without opening a page");
            Render(menu, "on");
            toggle.Select();
            Render(menu, "hover");
            menu.Items["exit"].PerformClick();
            Check(exited == 1 && startup.Enabled, "Quit must preserve login preference.");
            menu.SetStatus(null, true);
            Check(!toggle.Enabled && !menu.Items["open"].Enabled && !menu.Items["exit"].Enabled, "No new actions on shutdown");
            Render(menu, "closing");
            menu.SetStatus(null, true, true);
            Check(menu.Items["exit"].Enabled && menu.Items["exit"].Text.Contains("取消") &&
                  !menu.Items["open"].Enabled && !menu.Items["copy"].Enabled, "Only cancellation while reopening");
            menu.Items["exit"].PerformClick();
            Check(exited == 2 && startup.Enabled, "Cancel reopen without changing the login setting");
            menu.SetStatus(null, true);
            Check(!menu.Items["exit"].Enabled, "Back to draining");

            saved.Arguments = "--something-else";
            saved.Save();
            bool refused = false;
            try { startup.Enabled = false; }
            catch (InvalidOperationException) { refused = true; }
            Check(refused && File.Exists(link), "Unrelated shortcuts must survive.");
            File.Delete(link);
            Directory.Delete(dir);
        }
    }
}
