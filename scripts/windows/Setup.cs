using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

// Unified Windows x64 installer & upgrader: stops previous tray/daemon cleanly,
// installs tray + web + private Node.js + bundled plugins, and optionally configures
// Antigravity and Codex plugins bound to system Node >= 20 or the installed node.exe.
internal static class Setup
{
    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    private static string Local(string zh, string en)
    {
        return CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh" ? zh : en;
    }

    internal static string DefaultEventKey()
    {
        return @"Local\SessionTree." + WindowsIdentity.GetCurrent().User.Value;
    }

    private static string NormalizeFullPath(string path)
    {
        return Path.GetFullPath(path).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
    }

    private static bool IsProcessRunningFromPath(string processName, string expectedExePath)
    {
        string target = NormalizeFullPath(expectedExePath);
        Process[] list = Process.GetProcessesByName(processName);
        foreach (Process proc in list)
        {
            try
            {
                string fileName = proc.MainModule != null ? proc.MainModule.FileName : null;
                if (!String.IsNullOrEmpty(fileName) &&
                    String.Equals(NormalizeFullPath(fileName), target, StringComparison.OrdinalIgnoreCase))
                {
                    return true;
                }
            }
            catch (Win32Exception) { }
            catch (InvalidOperationException) { }
            finally { proc.Dispose(); }
        }
        return false;
    }

    private static bool WaitForFileUnlocked(string filePath, int timeoutMs)
    {
        if (!File.Exists(filePath)) return true;
        DateTime deadline = DateTime.UtcNow.AddMilliseconds(timeoutMs);
        while (true)
        {
            try
            {
                using (var fs = new FileStream(filePath, FileMode.Open, FileAccess.ReadWrite, FileShare.None))
                {
                    return true;
                }
            }
            catch (FileNotFoundException)
            {
                return true;
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }

            if (DateTime.UtcNow >= deadline) return false;
            Thread.Sleep(120);
        }
    }

    internal static bool StopRunningTrayAndWait(string eventKey, string appDir, int timeoutMs)
    {
        string trayExe = Path.Combine(appDir, "SessionTree.exe");
        EventWaitHandle stop;
        bool signaled = false;
        if (EventWaitHandle.TryOpenExisting(eventKey + ".Stop", out stop))
        {
            using (stop) stop.Set();
            signaled = true;
        }

        DateTime deadline = DateTime.UtcNow.AddMilliseconds(timeoutMs);
        while (DateTime.UtcNow < deadline)
        {
            bool running = IsProcessRunningFromPath("SessionTree", trayExe);
            if (!running)
            {
                if (WaitForFileUnlocked(trayExe, Math.Min(1500, Math.Max(200, (int)(deadline - DateTime.UtcNow).TotalMilliseconds))))
                    return true;
            }
            if (!signaled && EventWaitHandle.TryOpenExisting(eventKey + ".Stop", out stop))
            {
                using (stop) stop.Set();
                signaled = true;
            }
            Thread.Sleep(150);
        }
        return !IsProcessRunningFromPath("SessionTree", trayExe) && WaitForFileUnlocked(trayExe, 300);
    }

    private static string ReadProcessCommandLine(int pid)
    {
        try
        {
            var psi = new ProcessStartInfo(
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "WindowsPowerShell", "v1.0", "powershell.exe"),
                "-NoProfile -NonInteractive -Command \"(Get-CimInstance Win32_Process -Filter ('ProcessId=' + $env:ST_PID)).CommandLine\"")
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                StandardOutputEncoding = Encoding.UTF8
            };
            psi.EnvironmentVariables["ST_PID"] = pid.ToString(CultureInfo.InvariantCulture);
            using (var proc = Process.Start(psi))
            {
                string output = proc.StandardOutput.ReadToEnd();
                proc.WaitForExit(4000);
                return output != null ? output.Trim() : "";
            }
        }
        catch (Exception)
        {
            return "";
        }
    }

    private static bool ProbeSessionTreeWeb(int port)
    {
        if (port <= 0 || port > 65535) return false;
        try
        {
            var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + port.ToString(CultureInfo.InvariantCulture) + "/api/projects");
            req.Method = "POST";
            req.Timeout = 800;
            req.ReadWriteTimeout = 800;
            req.ContentType = "application/json";
            req.Headers["X-Session-Tree"] = "web";
            byte[] body = Encoding.UTF8.GetBytes("{}");
            req.ContentLength = body.Length;
            using (Stream s = req.GetRequestStream()) s.Write(body, 0, body.Length);
            using (var res = (HttpWebResponse)req.GetResponse())
            {
                if ((int)res.StatusCode != 200) return false;
                using (var reader = new StreamReader(res.GetResponseStream(), Encoding.UTF8))
                {
                    string text = reader.ReadToEnd();
                    return text.IndexOf("\"projects\"", StringComparison.Ordinal) >= 0;
                }
            }
        }
        catch (Exception)
        {
            return false;
        }
    }

    internal static int StopResidualDaemon(string appDataDir, int timeoutMs)
    {
        string runtimePath = Path.Combine(appDataDir, "web-runtime.json");
        int stoppedPid = 0;
        string raw = null;
        bool foreground = false;
        try
        {
            raw = File.ReadAllText(runtimePath, Encoding.UTF8);
            foreground = Regex.IsMatch(raw, "\"mode\"\\s*:\\s*\"foreground\"");
            Match match = Regex.Match(raw, "\"pid\"\\s*:\\s*(\\d+)");
            Match portMatch = Regex.Match(raw, "\"port\"\\s*:\\s*(\\d+)");
            Match startMatch = Regex.Match(raw, "\"startedAt\"\\s*:\\s*\"([^\"]+)\"");
            int port = 0;
            if (portMatch.Success) Int32.TryParse(portMatch.Groups[1].Value, NumberStyles.Integer, CultureInfo.InvariantCulture, out port);
            DateTime startedAt = DateTime.MinValue;
            bool hasStart = startMatch.Success && DateTime.TryParse(startMatch.Groups[1].Value, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out startedAt);

            if (match.Success && !foreground)
            {
                int pid;
                if (Int32.TryParse(match.Groups[1].Value, NumberStyles.Integer, CultureInfo.InvariantCulture, out pid) && pid > 0)
                {
                    Process proc = null;
                    try
                    {
                        proc = Process.GetProcessById(pid);
                        if (!proc.HasExited)
                        {
                            string cmdLine = ReadProcessCommandLine(pid);
                            bool verified = false;
                            if (!String.IsNullOrEmpty(cmdLine))
                            {
                                verified = cmdLine.IndexOf("server.mjs", StringComparison.OrdinalIgnoreCase) >= 0 &&
                                           Regex.IsMatch(cmdLine, @"(?:^|\s)--(?:daemon|tray)(?:\s|$)");
                            }
                            else if (proc.ProcessName.Equals("node", StringComparison.OrdinalIgnoreCase) &&
                                     hasStart &&
                                     Math.Abs((proc.StartTime.ToUniversalTime() - startedAt.ToUniversalTime()).TotalSeconds) < 60.0 &&
                                     ProbeSessionTreeWeb(port))
                            {
                                verified = true;
                            }

                            if (verified)
                            {
                                proc.Kill();
                                proc.WaitForExit(Math.Max(1000, timeoutMs));
                                stoppedPid = pid;
                            }
                        }
                    }
                    catch (ArgumentException) { }
                    catch (InvalidOperationException) { }
                    catch (Win32Exception) { }
                    finally
                    {
                        if (proc != null) proc.Dispose();
                    }
                }
            }
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }

        try
        {
            if (!foreground && raw != null && File.ReadAllText(runtimePath, Encoding.UTF8) == raw)
                File.Delete(runtimePath);
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }

        // A tray can remove the record before its child releases the image.
        // A client MCP may keep it mapped indefinitely, so this wait is bounded.
        string appNode = Path.Combine(appDataDir, "app", "node.exe");
        WaitForFileUnlocked(appNode, Math.Min(3000, timeoutMs));
        return stoppedPid;
    }

    private static bool DetectAntigravity()
    {
        string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        string appData = Environment.GetEnvironmentVariable("ANTIGRAVITY_APP_DATA_DIR");
        if (String.IsNullOrEmpty(appData) || appData.Trim().Length == 0)
            appData = Path.Combine(home, ".gemini", "antigravity");
        if (Directory.Exists(appData.Trim())) return true;

        string pluginsDir = Environment.GetEnvironmentVariable("SESSION_TREE_PLUGINS_DIR");
        if (String.IsNullOrEmpty(pluginsDir) || pluginsDir.Trim().Length == 0)
            pluginsDir = Path.Combine(home, ".gemini", "config", "plugins");
        return Directory.Exists(Path.Combine(pluginsDir.Trim(), "session-tree"));
    }

    private static bool DetectCodexFast()
    {
        string configured = Environment.GetEnvironmentVariable("SESSION_TREE_CODEX_PATH");
        if (!String.IsNullOrEmpty(configured) && File.Exists(configured.Trim())) return true;

        string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        string codexHome = Environment.GetEnvironmentVariable("CODEX_HOME");
        if (String.IsNullOrEmpty(codexHome) || codexHome.Trim().Length == 0)
            codexHome = Path.Combine(home, ".codex");
        if (Directory.Exists(codexHome.Trim())) return true;

        string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? "";
        string[] dirs = pathEnv.Split(new[] { ';' }, StringSplitOptions.RemoveEmptyEntries);
        foreach (string rawDir in dirs)
        {
            string dir = rawDir.Trim().Trim('"');
            if (dir.Length == 0) continue;
            try
            {
                if (File.Exists(Path.Combine(dir, "codex.exe")) || File.Exists(Path.Combine(dir, "codex.cmd")))
                    return true;
            }
            catch (Exception) { }
        }

        string localAppData = Environment.GetEnvironmentVariable("LOCALAPPDATA") ?? "";
        if (!String.IsNullOrEmpty(localAppData))
        {
            string packagesDir = Path.Combine(localAppData, "Packages");
            if (Directory.Exists(packagesDir))
            {
                try
                {
                    if (Directory.GetDirectories(packagesDir, "OpenAI.Codex_*").Length > 0)
                        return true;
                }
                catch (Exception) { }
            }
        }
        return false;
    }

    private static bool DetectCodexStorePackage()
    {
        try
        {
            var psi = new ProcessStartInfo(
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "WindowsPowerShell", "v1.0", "powershell.exe"),
                "-NoProfile -NonInteractive -Command \"if (Get-AppxPackage -Name 'OpenAI.Codex') { '1' }\"")
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                StandardOutputEncoding = Encoding.UTF8
            };
            using (var proc = Process.Start(psi))
            {
                string output = proc.StandardOutput.ReadToEnd();
                proc.WaitForExit(4000);
                return output != null && output.Trim() == "1";
            }
        }
        catch (Exception)
        {
            return false;
        }
    }

    private sealed class AgentSetupLine
    {
        public string Agent;
        public bool Ok;
        public string Message;
    }

    private sealed class InstallOutcome
    {
        public List<AgentSetupLine> AgentOutcomes = new List<AgentSetupLine>();
    }

    private static InstallOutcome RunInstall(bool setupAntigravity, bool setupCodex, Action<string> reportStatus)
    {
        string appDataDir = Path.Combine(Environment.GetEnvironmentVariable("LOCALAPPDATA"), "SessionTree");
        string appDir = Path.Combine(appDataDir, "app");

        reportStatus(Local("正在检查并停止旧版 SessionTree 服务…", "Stopping any running SessionTree service…"));
        if (!StopRunningTrayAndWait(DefaultEventKey(), appDir, 15000))
        {
            throw new IOException(Local(
                "旧版 SessionTree 仍在退出中（可能有后台任务尚未结束）。请稍候或从托盘退出后重试。",
                "Previous SessionTree is still exiting (a background task may be running). Please wait or quit from the tray and try again."));
        }
        StopResidualDaemon(appDataDir, 8000);

        reportStatus(Local("正在解压并校验安装文件…", "Extracting and verifying SessionTree files…"));
        string stage = Path.Combine(appDataDir, "setup-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(stage);
        try
        {
            using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
            using (var zip = new ZipArchive(stream, ZipArchiveMode.Read))
                zip.ExtractToDirectory(stage);

            var targets = new List<string>();
            if (setupAntigravity) targets.Add("antigravity");
            if (setupCodex) targets.Add("codex");

            string scriptArgs = "scripts/install-windows-tray.mjs --bundled";
            if (targets.Count > 0)
            {
                reportStatus(Local("正在安装应用并配置所选客户端插件…", "Installing app and configuring selected plugins…"));
                scriptArgs += " --setup-agents=" + String.Join(",", targets.ToArray());
            }

            var info = new ProcessStartInfo(Path.Combine(stage, "dist", "web", "node.exe"), scriptArgs)
            {
                WorkingDirectory = stage,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8
            };

            var outcome = new InstallOutcome();
            var stdoutLines = new List<string>();
            var stderrText = new StringBuilder();
            using (var job = Process.Start(info))
            {
                job.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e)
                {
                    if (e.Data != null)
                    {
                        lock (stdoutLines) stdoutLines.Add(e.Data);
                    }
                };
                job.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e)
                {
                    if (e.Data != null)
                    {
                        lock (stderrText) stderrText.AppendLine(e.Data);
                    }
                };
                job.BeginOutputReadLine();
                job.BeginErrorReadLine();
                job.WaitForExit();

                if (job.ExitCode != 0)
                    throw new IOException(Local("安装失败。", "Installation failed.") + "\n" + stderrText.ToString().Trim());
            }

            foreach (string line in stdoutLines)
            {
                if (line.StartsWith("SETUP_AGENT:", StringComparison.Ordinal))
                {
                    string rest = line.Substring("SETUP_AGENT:".Length);
                    int firstSep = rest.IndexOf(':');
                    if (firstSep > 0 && firstSep + 2 < rest.Length)
                    {
                        string agent = rest.Substring(0, firstSep);
                        string okFlag = rest.Substring(firstSep + 1, 1);
                        string msg = rest.Length > firstSep + 3 ? rest.Substring(firstSep + 3) : "";
                        outcome.AgentOutcomes.Add(new AgentSetupLine
                        {
                            Agent = agent,
                            Ok = okFlag == "1",
                            Message = msg
                        });
                    }
                }
            }
            return outcome;
        }
        finally
        {
            try { Directory.Delete(stage, true); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }

    private sealed class SetupForm : Form
    {
        private readonly CheckBox chkAntigravity;
        private readonly CheckBox chkCodex;
        private readonly Label lblStatus;
        private readonly ProgressBar progress;
        private readonly Button btnInstall;
        private readonly Button btnCancel;
        private bool userTouchedCodex;
        private bool installing;
        internal InstallOutcome Outcome;

        internal SetupForm(string title, Icon appIcon, bool agyDetected, bool codexDetected)
        {
            Text = title;
            Icon = appIcon;
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            Font = SystemFonts.MessageBoxFont;
            AutoScaleMode = AutoScaleMode.Font;
            ClientSize = new Size(490, 325);
            Padding = new Padding(18);

            var lblHeader = new Label
            {
                Location = new Point(18, 16),
                Size = new Size(454, 24),
                Font = new Font(Font.FontFamily, Font.Size + 2f, FontStyle.Bold),
                Text = Local("安装 SessionTree（托盘、网页与插件）", "Install SessionTree (Tray, Web App & Plugins)")
            };

            var lblDesc = new Label
            {
                Location = new Point(18, 44),
                Size = new Size(454, 38),
                Text = Local(
                    "为当前用户安装托盘程序、本地网页与私有 Node.js 运行时，并添加桌面和开始菜单快捷方式。如已有旧版正在运行，安装前将自动优雅退出。",
                    "Install the tray app, local web app, and private Node.js runtime for this user with desktop and Start menu shortcuts. Any running older tray exits automatically.")
            };

            var grpPlugins = new GroupBox
            {
                Location = new Point(18, 90),
                Size = new Size(454, 132),
                Text = Local("同时配置客户端插件（可选）", "Configure client plugins (optional)")
            };

            chkAntigravity = new CheckBox
            {
                Location = new Point(14, 24),
                Size = new Size(426, 24),
                Checked = agyDetected,
                Text = Local(
                    "配置 Antigravity 插件（侧栏面板、MCP 与 Hook）" + (agyDetected ? "（已检测到）" : "（未检测到）"),
                    "Configure Antigravity plugin (panel, MCP & hooks)" + (agyDetected ? " (detected)" : " (not detected)"))
            };

            chkCodex = new CheckBox
            {
                Location = new Point(14, 54),
                Size = new Size(426, 24),
                Checked = codexDetected,
                Text = Local(
                    "配置 Codex 插件（桌面端与 CLI 本地插件）" + (codexDetected ? "（已检测到）" : "（未检测到）"),
                    "Configure Codex plugin (desktop & CLI)" + (codexDetected ? " (detected)" : " (not detected)"))
            };
            chkCodex.CheckedChanged += delegate { userTouchedCodex = true; };

            var lblTip = new Label
            {
                Location = new Point(14, 84),
                Size = new Size(426, 38),
                ForeColor = SystemColors.GrayText,
                Text = Local(
                    "提示：缺少系统 Node.js 时将自动绑定内置运行时；若未勾选或稍后才安装客户端，可随时在网页右上角「客户端体检」一键补装。",
                    "Tip: Uses system Node.js 20+ or binds the bundled runtime automatically. You can also install or repair plugins anytime in the web Doctor panel.")
            };

            grpPlugins.Controls.Add(chkAntigravity);
            grpPlugins.Controls.Add(chkCodex);
            grpPlugins.Controls.Add(lblTip);

            lblStatus = new Label
            {
                Location = new Point(18, 232),
                Size = new Size(454, 20),
                Text = Local("准备就绪。点击「开始安装」继续。", "Ready. Click Install to continue.")
            };

            progress = new ProgressBar
            {
                Location = new Point(18, 255),
                Size = new Size(454, 14),
                Style = ProgressBarStyle.Marquee,
                Visible = false
            };

            btnInstall = new Button
            {
                Location = new Point(282, 282),
                Size = new Size(92, 28),
                Text = Local("开始安装", "Install")
            };
            btnCancel = new Button
            {
                Location = new Point(380, 282),
                Size = new Size(92, 28),
                Text = Local("取消", "Cancel"),
                DialogResult = DialogResult.Cancel
            };

            AcceptButton = btnInstall;
            CancelButton = btnCancel;

            btnInstall.Click += async delegate { await BeginInstallAsync(title); };

            FormClosing += delegate(object sender, FormClosingEventArgs e)
            {
                if (installing && e.CloseReason == CloseReason.UserClosing)
                    e.Cancel = true;
            };

            Shown += async delegate
            {
                if (!codexDetected)
                {
                    bool storeFound = await Task.Run((Func<bool>)DetectCodexStorePackage);
                    if (storeFound && !installing && !userTouchedCodex)
                    {
                        chkCodex.Checked = true;
                        userTouchedCodex = false;
                        chkCodex.Text = Local(
                            "配置 Codex 插件（桌面端与 CLI 本地插件）（已检测到）",
                            "Configure Codex plugin (desktop & CLI) (detected)");
                    }
                }
            };

            Controls.AddRange(new Control[] { lblHeader, lblDesc, grpPlugins, lblStatus, progress, btnInstall, btnCancel });
        }

        private async Task BeginInstallAsync(string title)
        {
            if (installing) return;
            installing = true;
            bool agy = chkAntigravity.Checked;
            bool codex = chkCodex.Checked;
            chkAntigravity.Enabled = false;
            chkCodex.Enabled = false;
            btnInstall.Enabled = false;
            btnCancel.Enabled = false;
            progress.Visible = true;
            ControlBox = false;

            try
            {
                Outcome = await Task.Run(() => RunInstall(agy, codex, status =>
                {
                    if (!IsDisposed)
                        BeginInvoke((Action)(() => lblStatus.Text = status));
                }));
                installing = false;
                DialogResult = DialogResult.OK;
                Close();
            }
            catch (Exception ex)
            {
                installing = false;
                progress.Visible = false;
                chkAntigravity.Enabled = true;
                chkCodex.Enabled = true;
                btnInstall.Enabled = true;
                btnCancel.Enabled = true;
                ControlBox = true;
                lblStatus.Text = Local("安装未完成，请重试。", "Installation did not complete.");
                MessageBox.Show(this, ex.Message, title, MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }
    }

    [STAThread]
    private static int Main(string[] args)
    {
        SetProcessDPIAware();
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);

        string version = FileVersionInfo.GetVersionInfo(Application.ExecutablePath).ProductVersion;
        string title = "SessionTree " + version;

        bool agyDetected = DetectAntigravity();
        bool codexDetected = DetectCodexFast();

        InstallOutcome outcome;
        using (var icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath))
        using (var form = new SetupForm(title, icon, agyDetected, codexDetected))
        {
            if (form.ShowDialog() != DialogResult.OK) return 0;
            outcome = form.Outcome;
        }

        var summary = new StringBuilder();
        summary.AppendLine(Local("✓ SessionTree 托盘与本地网页已安装完成。", "✓ SessionTree tray and local web app installed."));
        bool hasPluginWarning = false;
        if (outcome != null && outcome.AgentOutcomes.Count > 0)
        {
            summary.AppendLine();
            foreach (AgentSetupLine item in outcome.AgentOutcomes)
            {
                if (!item.Ok) hasPluginWarning = true;
                string label = item.Agent == "antigravity" ? "Antigravity" : "Codex";
                summary.AppendLine((item.Ok ? "✓ " : "⚠ ") + label + ": " + item.Message);
            }
        }
        summary.AppendLine();
        summary.Append(Local("现在打开 SessionTree？", "Open SessionTree now?"));

        MessageBoxIcon msgIcon = hasPluginWarning ? MessageBoxIcon.Warning : MessageBoxIcon.Information;
        if (MessageBox.Show(summary.ToString(), title, MessageBoxButtons.YesNo, msgIcon) == DialogResult.Yes)
        {
            Process.Start(Path.Combine(Environment.GetEnvironmentVariable("LOCALAPPDATA"), "SessionTree", "app", "SessionTree.exe"));
        }
        return 0;
    }
}
