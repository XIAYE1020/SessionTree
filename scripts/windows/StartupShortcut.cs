using System;
using System.IO;
using System.Runtime.InteropServices;

// An ordinary shortcut in the current user's Startup folder. The link itself
// is the setting, so updates do not have to migrate any extra preferences.
internal sealed class StartupShortcut
{
    private readonly string directory;
    private readonly string executable;
    internal const string BackgroundArgument = "--background";

    internal StartupShortcut(string directory, string executable)
    {
        this.directory = directory;
        // WinForms sometimes returns mixed separators for paths containing '#'.
        this.executable = Path.GetFullPath(executable);
    }

    private string LinkPath
    {
        get
        {
            if (String.IsNullOrEmpty(directory) || !Path.IsPathRooted(directory))
                throw new DirectoryNotFoundException("找不到当前用户的 Windows 启动文件夹。");
            return Path.Combine(directory, "SessionTree.lnk");
        }
    }

    private void WithLink(Action<dynamic> action)
    {
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell", true));
        try
        {
            dynamic link = shell.CreateShortcut(LinkPath);
            try { action(link); }
            finally { Marshal.FinalReleaseComObject(link); }
        }
        finally { Marshal.FinalReleaseComObject(shell); }
    }

    internal bool Enabled
    {
        get
        {
            if (!File.Exists(LinkPath)) return false;
            WithLink(link => {
                if (!String.Equals((string)link.TargetPath, executable, StringComparison.OrdinalIgnoreCase) ||
                    ((string)link.Arguments).Trim() != BackgroundArgument)
                    throw new InvalidOperationException("启动文件夹已有其他同名快捷方式，请检查 " + LinkPath);
            });
            return true;
        }
        set
        {
            if (Enabled == value) return;
            if (!value)
            {
                File.Delete(LinkPath);
                return;
            }
            Directory.CreateDirectory(directory);
            WithLink(link => {
                link.TargetPath = executable;
                link.WorkingDirectory = Path.GetDirectoryName(executable);
                link.Arguments = BackgroundArgument;
                link.Description = "登录 Windows 后在后台启动 SessionTree";
                link.IconLocation = executable + ",0";
                link.Save();
            });
        }
    }
}
