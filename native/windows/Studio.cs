// Compiled with Windows' .NET Framework C# compiler. The browser hosts both instruments.
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

[assembly: System.Reflection.AssemblyTitle("Music Practice Studio")]
[assembly: System.Reflection.AssemblyProduct("Music Practice Studio")]

internal sealed class Studio : Form
{
    const string NameOfApp = "Music Practice Studio";
    const string Instance = @"Local\MusicPracticeStudio.822BF8C0";
    static readonly Color Teal = Color.FromArgb(6, 114, 105);
    static readonly Regex Ready = new Regex(@"^Music Practice Studio is ready at (http://localhost:([0-9]{1,5})/studio/)$");

    readonly bool smoke, noBrowser;
    readonly Label status, scannerStatus;
    readonly Button open, scanner;
    readonly TextBox address;
    Process server;
    bool scanning, closing;

    [STAThread]
    static int Main(string[] args)
    {
        bool smoke = args.Length == 1 && args[0] == "--smoke";
        // The installer checks this same mutex before updating or uninstalling.
        bool first;
        using (var reopen = new EventWaitHandle(false, EventResetMode.AutoReset, smoke ? null : Instance + ".Open"))
        using (var mutex = new Mutex(false, smoke ? null : Instance, out first))
        {
            if (!smoke && !first) { reopen.Set(); return 0; }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            using (var window = new Studio(smoke, Array.IndexOf(args, "--no-browser") >= 0))
            using (var timer = new System.Windows.Forms.Timer { Interval = 350 })
            {
                timer.Tick += delegate {
                    if (!reopen.WaitOne(0)) return;
                    window.WindowState = FormWindowState.Normal;
                    window.Activate();
                    window.OpenBrowser();
                };
                timer.Start();
                Application.Run(window);
                return Environment.ExitCode;
            }
        }
    }

    Studio(bool smoke, bool noBrowser)
    {
        this.smoke = smoke;
        this.noBrowser = noBrowser || smoke;
        if (smoke) { Opacity = 0; ShowInTaskbar = false; Environment.ExitCode = 1; }
        SuspendLayout();
        Text = NameOfApp;
        Icon = System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        Font = new Font("Segoe UI", 10);
        BackColor = Color.FromArgb(249, 247, 241);
        ForeColor = Color.FromArgb(25, 47, 49);
        FormBorderStyle = FormBorderStyle.FixedSingle;
        MaximizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        AutoScaleDimensions = new SizeF(96, 96);
        AutoScaleMode = AutoScaleMode.Dpi;
        ClientSize = new Size(492, 326);

        Controls.Add(new PictureBox { Bounds = new Rectangle(24, 22, 40, 40),
            Image = Icon.ToBitmap(), SizeMode = PictureBoxSizeMode.Zoom });
        Caption(NameOfApp, 74, 23, 390, 38).Font = new Font("Georgia", 17, FontStyle.Bold);
        status = Caption("Opening Studio in your browser…", 24, 78, 444, 26);
        address = new TextBox { Bounds = new Rectangle(24, 106, 444, 26),
            ReadOnly = true, AccessibleName = "Local Studio address", ForeColor = Teal,
            BackColor = BackColor, BorderStyle = BorderStyle.None };
        Controls.Add(address);
        open = ActionButton("&Open Studio", 24, 142, 185);
        open.BackColor = Teal;
        open.ForeColor = Color.White;
        open.Enabled = false;
        open.Click += delegate { OpenBrowser(); };
        AcceptButton = open;
        ActionButton("&Quit Studio", 323, 142, 145).Click += delegate { Close(); };
        Controls.Add(new Panel { Bounds = new Rectangle(24, 203, 444, 1), BackColor = Color.FromArgb(210, 215, 210) });
        Caption("Sheet music scanner", 24, 219, 270, 28).Font = new Font(Font, FontStyle.Bold);
        scannerStatus = Caption("Optional download for reading notes from PDFs and photos.", 24, 252, 263, 65);
        scanner = ActionButton("Set up &scanner", 305, 240, 163);
        scanner.Click += async delegate { await SetupScanner(); };
        ResumeLayout(true);
    }

    Label Caption(string text, int x, int y, int w, int h)
    {
        var label = new Label { Text = text, Bounds = new Rectangle(x, y, w, h), UseMnemonic = false };
        Controls.Add(label);
        return label;
    }

    Button ActionButton(string text, int x, int y, int w)
    {
        var button = new Button { Text = text, Bounds = new Rectangle(x, y, w, 41),
            FlatStyle = FlatStyle.Flat, BackColor = Color.White };
        Controls.Add(button);
        return button;
    }

    void OpenBrowser()
    {
        if (!open.Enabled || noBrowser) return;
        try { Process.Start(new ProcessStartInfo(address.Text) { UseShellExecute = true }); }
        catch { status.Text = "Copy the address below into your browser to practice."; }
    }

    Process StartNode(string script)
    {
        string root = AppDomain.CurrentDomain.BaseDirectory;
        // WinForms opens the URL directly. No command shell or console is needed.
        string args = @"scripts\" + script + ".mjs" + (script == "launch" ? " --no-browser" : "");
        var info = new ProcessStartInfo(Path.Combine(root, @"runtime\node.exe"), args) {
            WorkingDirectory = root, CreateNoWindow = true, UseShellExecute = false,
            RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8
        };
        // Keep unrelated developer settings out of the packaged runtime.
        foreach (string key in new[] { "NODE_OPTIONS", "NODE_PATH", "PORT", "STUDIO_SMOKE" })
            info.EnvironmentVariables.Remove(key);
        info.EnvironmentVariables["STUDIO_DESKTOP"] = "1";
        if (smoke) info.EnvironmentVariables["STUDIO_SMOKE"] = "1";
        return Process.Start(info);
    }

    // Read both pipes concurrently. Awaiting the messages on the UI thread keeps
    // scanner progress visible and lets us handle a ready message before exit.
    static async Task MonitorNode(Process child, Action<string> output)
    {
        var errors = child.StandardError.ReadToEndAsync();
        string line;
        while ((line = await child.StandardOutput.ReadLineAsync()) != null) output(line);
        string reason = (await errors).Trim();
        await Task.Run(() => child.WaitForExit());
        if (child.ExitCode != 0)
            throw new IOException(reason.Length > 0 ? reason : "Close Studio and try again.");
    }

    protected override async void OnShown(EventArgs e)
    {
        base.OnShown(e);
        try
        {
            bool verified = false, reused = false;
            server = StartNode("launch");
            await MonitorNode(server, line => {
                if (line.StartsWith("Studio is already running.")) reused = true;
                if (line.StartsWith("Studio launcher check passed.")) verified = true;
                var match = Ready.Match(line);
                if (!match.Success || closing) return;
                int port = int.Parse(match.Groups[2].Value);
                if (port < 1 || port > 65535) return;
                address.Text = match.Groups[1].Value;
                status.Text = "Studio is ready. Keep this window open while you practice.";
                open.Enabled = true;
                OpenBrowser();
            });
            if (closing) return;
            if (smoke && verified && await SetupScanner()) Environment.ExitCode = 0;
            else if (!smoke && !reused) throw new IOException("Studio stopped. Reopen the app to try again.");
            Close();
        }
        catch (Exception error)
        {
            if (closing) return;
            open.Enabled = false;
            status.Text = "Studio stopped. Close this window and try again.";
            if (!smoke) MessageBox.Show(this, error.Message, NameOfApp, MessageBoxButtons.OK, MessageBoxIcon.Error);
            Close();
        }
    }

    async Task<bool> SetupScanner()
    {
        scanning = true;
        scanner.Enabled = false;
        scannerStatus.Text = "Checking for Audiveris…";
        try
        {
            bool verified = false;
            using (var child = StartNode("setup-scanner"))
                await MonitorNode(child, line => {
                    if (line.StartsWith("Scanner launcher check passed.")) verified = true;
                    scannerStatus.Text = line;
                });
            scannerStatus.Text = "Scanner ready. Open a PDF or photo in Piano to try it.";
            scanner.Text = "Installed";
            return !smoke || verified;
        }
        catch (Exception error)
        {
            scannerStatus.Text = "Setup didn’t finish. You can keep practicing without the scanner.";
            scanner.Enabled = true;
            if (!smoke) MessageBox.Show(this, error.Message, "Scanner setup", MessageBoxButtons.OK, MessageBoxIcon.Information);
            return false;
        }
        finally { scanning = false; }
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (scanning && e.CloseReason == CloseReason.UserClosing)
        {
            e.Cancel = true;
            MessageBox.Show(this, "Finish scanner setup or cancel its installer before quitting.", NameOfApp);
            return;
        }
        closing = true;
        if (server != null)
        {
            using (server)
            {
                // Never search for Node processes by name or try to stop another copy.
                try
                {
                    if (!server.HasExited)
                    {
                        try { server.StandardInput.WriteLine("quit"); server.StandardInput.Close(); }
                        catch (IOException) { /* Already exiting. */ }
                        if (!server.WaitForExit(5000)) server.Kill();
                    }
                }
                catch (InvalidOperationException) { /* The process has already ended. */ }
            }
        }
        base.OnFormClosing(e);
    }
}
