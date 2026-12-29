using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace SmlposTeamSyncWizard
{
    internal static class Program
    {
        [STAThread]
        private static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new WizardForm());
        }
    }

    internal sealed class WizardForm : Form
    {
        private const string InstallerName = "SMLPOS-v1.9.1039-TeamSync-Setup.exe";
        private const string TarballName = "team-sync-api-update.tar.gz";

        private static readonly Regex Uuid7Regex = new Regex(
            @"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-7[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$",
            RegexOptions.Compiled);
        private static readonly Regex Hex64Regex = new Regex(@"^[0-9a-fA-F]{64}$", RegexOptions.Compiled);
        private static readonly Regex HostRegex = new Regex(@"^[a-zA-Z0-9._-]+$", RegexOptions.Compiled);

        private readonly string baseDir;
        private readonly string installerPath;
        private readonly string tarballPath;

        private readonly Label statusBanner;
        private readonly TextBox logBox;
        private readonly TextBox backupDirBox;
        private readonly TextBox seedIdBox;
        private readonly TextBox seedHashBox;
        private readonly TextBox sshHostBox;
        private readonly TextBox sshUserBox;
        private readonly TextBox sshKeyBox;
        private readonly TextBox adminUserBox;
        private readonly TextBox adminPassBox;
        private readonly Button adminBtn;

        private readonly Label step1Badge;
        private readonly Label step2Badge;
        private readonly Label step3Badge;
        private readonly Label step4Badge;
        private readonly Label step5Badge;

        private readonly Button backupBtn;
        private readonly Button kitBtn;
        private readonly Button installBtn;
        private readonly Button pasteBtn;
        private readonly Button patchBtn;
        private readonly Button lockBtn;
        private readonly Button healthBtn;
        private readonly Button checkBtn;

        public WizardForm()
        {
            baseDir = AppDomain.CurrentDomain.BaseDirectory;
            installerPath = Path.Combine(baseDir, InstallerName);
            tarballPath = Path.Combine(baseDir, TarballName);

            Text = "SMLPOS Team Sync · Assistant d'installation";
            Size = new Size(830, 760);
            MinimumSize = new Size(770, 690);
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(252, 248, 255);
            Font = new Font("Segoe UI", 9.5f, FontStyle.Regular);

            var root = new TableLayoutPanel
            {
                Dock = DockStyle.Fill,
                Padding = new Padding(16),
                ColumnCount = 1,
                RowCount = 3
            };
            root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            root.RowStyles.Add(new RowStyle(SizeType.Percent, 62f));
            root.RowStyles.Add(new RowStyle(SizeType.Percent, 38f));
            Controls.Add(root);

            // Header
            var header = new Panel
            {
                Dock = DockStyle.Top,
                AutoSize = true,
                BackColor = Color.FromArgb(234, 221, 255),
                Padding = new Padding(16, 12, 16, 12),
                Margin = new Padding(0, 0, 0, 10)
            };
            var title = new Label
            {
                Text = "SMLPOS Team Sync · Assistant Seed PC & Hetzner",
                Font = new Font("Segoe UI", 13.5f, FontStyle.Bold),
                ForeColor = Color.FromArgb(36, 26, 51),
                AutoSize = true,
                Location = new Point(14, 10)
            };
            statusBanner = new Label
            {
                Text = "Verification des fichiers locaux...",
                Font = new Font("Segoe UI", 9f, FontStyle.Regular),
                ForeColor = Color.FromArgb(72, 56, 98),
                AutoSize = true,
                Location = new Point(16, 39)
            };
            header.Controls.Add(title);
            header.Controls.Add(statusBanner);
            root.Controls.Add(header, 0, 0);

            // Steps Scroll Panel
            var stepsScroll = new Panel { Dock = DockStyle.Fill, AutoScroll = true };
            var stepsStack = new FlowLayoutPanel
            {
                Dock = DockStyle.Top,
                FlowDirection = FlowDirection.TopDown,
                WrapContents = false,
                AutoSize = true,
                Width = 758
            };
            stepsScroll.Controls.Add(stepsStack);
            root.Controls.Add(stepsScroll, 0, 1);

            // STEP 1: USB Backup
            var s1 = MakeCard("1. Sauvegarde USB du Seed PC (%APPDATA%\\SMLPOS)", out step1Badge);
            backupDirBox = new TextBox { Width = 460, ReadOnly = true };
            var browseBackup = MakeButton("Parcourir...", false, 105);
            browseBackup.Click += delegate
            {
                using (var dlg = new FolderBrowserDialog { Description = "Choisissez le dossier de sauvegarde USB pour SMLPOS" })
                {
                    if (dlg.ShowDialog(this) == DialogResult.OK) backupDirBox.Text = dlg.SelectedPath;
                }
            };
            backupBtn = MakeButton("Sauvegarder & verifier", true, 165);
            backupBtn.Click += async delegate { await RunBackupAsync(); };
            kitBtn = MakeButton("Copier kit sur USB", false, 150);
            kitBtn.Click += async delegate { await CopyKitToUsbAsync(); };
            s1.Controls.Add(MakeRow(backupDirBox, browseBackup));
            s1.Controls.Add(MakeRow(backupBtn, kitBtn));
            stepsStack.Controls.Add(s1);

            // STEP 2: Install SMLPOS
            var s2 = MakeCard("2. Installer / mettre a jour SMLPOS Team Sync", out step2Badge);
            s2.Controls.Add(new Label
            {
                Text = "Ferme automatiquement le controle d'instance active avant d'installer SMLPOS v1.9.1039.",
                AutoSize = true,
                ForeColor = Color.FromArgb(85, 73, 105),
                Margin = new Padding(0, 0, 0, 6)
            });
            installBtn = MakeButton("Lancer l'installateur", true, 190);
            installBtn.Click += async delegate { await RunInstallerAsync(); };
            checkBtn = MakeButton("Diagnostic systeme", false, 165);
            checkBtn.Click += async delegate { await RunPreflightAsync(); };
            s2.Controls.Add(MakeRow(installBtn, checkBtn));
            stepsStack.Controls.Add(s2);

            // STEP 3: Seed PC Identity
            var s3 = MakeCard("3. Identite du Seed PC (Parametres -> Equipe & Sync)", out step3Badge);
            seedIdBox = new TextBox { Width = 330 };
            seedHashBox = new TextBox { Width = 330 };
            pasteBtn = MakeButton("Coller commande copiee", false, 190);
            pasteBtn.Click += delegate { PasteFromClipboard(); };
            s3.Controls.Add(MakeLabeled("ID (UUIDv7) :", seedIdBox));
            s3.Controls.Add(MakeLabeled("Hash (SHA-256) :", seedHashBox));
            s3.Controls.Add(pasteBtn);
            stepsStack.Controls.Add(s3);

            // STEP 4: Patch Hetzner
            var s4 = MakeCard("4. Patcher le serveur Hetzner (sauvegarde PG auto + migrations)", out step4Badge);
            sshHostBox = new TextBox { Width = 170, Text = "2.28.64.69" };
            sshUserBox = new TextBox { Width = 110, Text = "deploy" };
            var sshDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".ssh");
            var preferredKey = Path.Combine(sshDir, "pos_codex");
            if (!File.Exists(preferredKey)) preferredKey = Path.Combine(sshDir, "smlpos-staging");
            sshKeyBox = new TextBox { Width = 320, Text = File.Exists(preferredKey) ? preferredKey : "" };
            var browseKey = MakeButton("Cle SSH...", false, 95);
            browseKey.Click += delegate
            {
                using (var dlg = new OpenFileDialog { Title = "Choisir votre cle privee SSH", InitialDirectory = sshDir })
                {
                    if (dlg.ShowDialog(this) == DialogResult.OK) sshKeyBox.Text = dlg.FileName;
                }
            };
            s4.Controls.Add(MakeRow(
                new Label { Text = "Hote:", AutoSize = true, Margin = new Padding(0, 6, 4, 0) }, sshHostBox,
                new Label { Text = "Utilisateur:", AutoSize = true, Margin = new Padding(10, 6, 4, 0) }, sshUserBox));
            s4.Controls.Add(MakeRow(
                new Label { Text = "Cle SSH:", AutoSize = true, Margin = new Padding(0, 6, 4, 0) }, sshKeyBox, browseKey));
            patchBtn = MakeButton("Envoyer & patcher Hetzner (ouvrir Seed initial)", true, 320);
            patchBtn.Click += async delegate { await RunHetznerPatchAsync(true); };
            healthBtn = MakeButton("Verifier /health", false, 140);
            healthBtn.Click += async delegate { await CheckHealthAsync(); };
            s4.Controls.Add(MakeRow(patchBtn, healthBtn));

            adminUserBox = new TextBox { Width = 140, Text = "hamdi" };
            adminPassBox = new TextBox { Width = 190, UseSystemPasswordChar = true };
            adminBtn = MakeButton("Creer compte Admin (12+ car.)", false, 220);
            adminBtn.Click += async delegate { await CreateAdminUserAsync(); };
            s4.Controls.Add(MakeRow(
                new Label { Text = "Admin :", AutoSize = true, Margin = new Padding(0, 6, 4, 0) }, adminUserBox,
                new Label { Text = "Mot de passe :", AutoSize = true, Margin = new Padding(8, 6, 4, 0) }, adminPassBox,
                adminBtn));
            stepsStack.Controls.Add(s4);

            // STEP 5: Lock Seed
            var s5 = MakeCard("5. Apres le Seed initial dans SMLPOS -> Verrouiller le Seed", out step5Badge);
            s5.Controls.Add(new Label
            {
                Text = "Une fois le Seed valide sur le Seed PC, cliquez ici pour fermer SEED tout en gardant Team Sync actif.",
                AutoSize = true,
                ForeColor = Color.FromArgb(85, 73, 105),
                Margin = new Padding(0, 0, 0, 6)
            });
            lockBtn = MakeButton("Verrouiller le Seed (Production)", true, 260);
            lockBtn.Click += async delegate { await RunHetznerPatchAsync(false); };
            s5.Controls.Add(lockBtn);
            stepsStack.Controls.Add(s5);

            // Log Box
            var logGroup = new GroupBox
            {
                Text = "Journal d'operations",
                Dock = DockStyle.Fill,
                Margin = new Padding(0, 10, 0, 0),
                Padding = new Padding(8)
            };
            logBox = new TextBox
            {
                Dock = DockStyle.Fill,
                Multiline = true,
                ReadOnly = true,
                ScrollBars = ScrollBars.Vertical,
                BackColor = Color.FromArgb(26, 20, 38),
                ForeColor = Color.FromArgb(228, 244, 236),
                Font = new Font("Consolas", 9f)
            };
            logGroup.Controls.Add(logBox);
            root.Controls.Add(logGroup, 0, 2);

            Load += async delegate { await RunPreflightAsync(); };
        }

        private FlowLayoutPanel MakeCard(string heading, out Label badge)
        {
            var card = new FlowLayoutPanel
            {
                FlowDirection = FlowDirection.TopDown,
                WrapContents = false,
                AutoSize = true,
                Width = 750,
                BackColor = Color.White,
                BorderStyle = BorderStyle.FixedSingle,
                Padding = new Padding(12, 8, 12, 10),
                Margin = new Padding(0, 0, 0, 8)
            };
            var top = new FlowLayoutPanel { FlowDirection = FlowDirection.LeftToRight, AutoSize = true, WrapContents = false, Margin = new Padding(0, 0, 0, 6) };
            top.Controls.Add(new Label
            {
                Text = heading,
                Font = new Font("Segoe UI", 10f, FontStyle.Bold),
                ForeColor = Color.FromArgb(36, 26, 51),
                AutoSize = true,
                Margin = new Padding(0, 0, 12, 0)
            });
            badge = new Label
            {
                Text = "En attente",
                Font = new Font("Segoe UI", 8f, FontStyle.Bold),
                ForeColor = Color.FromArgb(95, 83, 112),
                BackColor = Color.FromArgb(238, 234, 246),
                Padding = new Padding(6, 2, 6, 2),
                AutoSize = true
            };
            top.Controls.Add(badge);
            card.Controls.Add(top);
            return card;
        }

        private static FlowLayoutPanel MakeRow(params Control[] controls)
        {
            var row = new FlowLayoutPanel { FlowDirection = FlowDirection.LeftToRight, AutoSize = true, WrapContents = false, Margin = new Padding(0, 2, 0, 4) };
            foreach (var c in controls) row.Controls.Add(c);
            return row;
        }

        private static FlowLayoutPanel MakeLabeled(string label, Control input)
        {
            return MakeRow(new Label { Text = label, Width = 115, Margin = new Padding(0, 5, 0, 0) }, input);
        }

        private static Button MakeButton(string text, bool primary, int width)
        {
            return new Button
            {
                Text = text,
                Width = width,
                Height = 31,
                FlatStyle = FlatStyle.Flat,
                BackColor = primary ? Color.FromArgb(101, 82, 141) : Color.FromArgb(234, 221, 255),
                ForeColor = primary ? Color.White : Color.FromArgb(36, 26, 51),
                Font = new Font("Segoe UI", 9f, FontStyle.Bold),
                Margin = new Padding(4, 2, 4, 2),
                Cursor = Cursors.Hand
            };
        }

        private void SetBadge(Label badge, string text, bool ok)
        {
            if (InvokeRequired) { BeginInvoke(new Action(delegate { SetBadge(badge, text, ok); })); return; }
            badge.Text = text;
            badge.BackColor = ok ? Color.FromArgb(201, 235, 223) : Color.FromArgb(255, 220, 197);
            badge.ForeColor = ok ? Color.FromArgb(20, 74, 52) : Color.FromArgb(110, 50, 20);
        }

        private void Log(string line)
        {
            if (InvokeRequired) { BeginInvoke(new Action(delegate { Log(line); })); return; }
            logBox.AppendText(string.Format("[{0:HH:mm:ss}] {1}{2}", DateTime.Now, line, Environment.NewLine));
        }

        private void SetBusy(bool busy)
        {
            if (InvokeRequired) { BeginInvoke(new Action(delegate { SetBusy(busy); })); return; }
            backupBtn.Enabled = !busy;
            kitBtn.Enabled = !busy;
            installBtn.Enabled = !busy;
            pasteBtn.Enabled = !busy;
            patchBtn.Enabled = !busy;
            lockBtn.Enabled = !busy;
            healthBtn.Enabled = !busy;
            checkBtn.Enabled = !busy;
            if (adminBtn != null) adminBtn.Enabled = !busy;
        }

        private async Task RunPreflightAsync()
        {
            SetBusy(true);
            try
            {
                Log("--- Diagnostic systeme ---");
                var hasExe = File.Exists(installerPath);
                var hasTar = File.Exists(tarballPath);
                if (hasExe)
                {
                    var exeHash = await Task.Run(delegate { return Sha256File(installerPath); });
                    Log("OK Installateur : " + InstallerName + " (SHA-256 " + exeHash.Substring(0, 16) + "...)");
                }
                else Log("MANQUANT : " + installerPath);

                if (hasTar)
                {
                    var tarHash = await Task.Run(delegate { return Sha256File(tarballPath); });
                    Log("OK Paquet Hetzner : " + TarballName + " (SHA-256 " + tarHash.Substring(0, 16) + "...)");
                }
                else Log("MANQUANT : " + tarballPath);

                var smlProcs = Process.GetProcessesByName("SMLPOS");
                if (smlProcs.Length > 0)
                    Log("ATTENTION : SMLPOS est actuellement ouvert (" + smlProcs.Length + " processus). Fermez-le avant sauvegarde/installation.");
                else
                    Log("OK SMLPOS est ferme.");

                var hasSsh = CommandExists("ssh.exe");
                var hasScp = CommandExists("scp.exe");
                Log((hasSsh && hasScp) ? "OK OpenSSH Windows (ssh.exe / scp.exe) detecte." : "ATTENTION : OpenSSH Windows absent (installez la fonctionnalite OpenSSH Client).");

                var host = sshHostBox.Text.Trim();
                if (HostRegex.IsMatch(host))
                {
                    var reachable = await Task.Run(delegate { return CheckTcpPort(host, 22, 4000); });
                    Log(reachable ? ("OK Port TCP 22 joignable sur " + host) : ("ATTENTION : Port TCP 22 bloque/timeout sur " + host + " (firewall ou ban fail2ban temporaire)."));
                }

                statusBanner.Text = (hasExe && hasTar)
                    ? "OK Fichiers prets. Suivez les etapes 1 -> 5 ci-dessous."
                    : "ATTENTION : placez cet assistant dans le meme dossier que l'installateur et le tarball.";
            }
            catch (Exception ex)
            {
                Log("ERREUR diagnostic : " + ex.Message);
            }
            finally { SetBusy(false); }
        }

        private void PasteFromClipboard()
        {
            var text = Clipboard.GetText() ?? string.Empty;
            var idMatch = Regex.Match(text, @"([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-7[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12})");
            var hashMatch = Regex.Match(text, @"\b([0-9a-fA-F]{64})\b");
            if (idMatch.Success) seedIdBox.Text = idMatch.Groups[1].Value.ToLowerInvariant();
            if (hashMatch.Success) seedHashBox.Text = hashMatch.Groups[1].Value.ToLowerInvariant();
            if (idMatch.Success && hashMatch.Success)
            {
                SetBadge(step3Badge, "Pret", true);
                Log("Identite Seed PC detectee : " + seedIdBox.Text);
            }
            else
            {
                Log("Presse-papiers : impossible de trouver UUIDv7 + SHA-256 (64 hex).");
                MessageBox.Show(this, "Copiez la commande depuis SMLPOS -> Parametres -> Equipe & Sync -> Preparer & copier commande Seed PC.", "Information", MessageBoxButtons.OK, MessageBoxIcon.Information);
            }
        }

        private bool EnsureSmlposClosed()
        {
            var procs = Process.GetProcessesByName("SMLPOS");
            if (procs.Length == 0) return true;
            var res = MessageBox.Show(this, "SMLPOS est ouvert. Fermez-le pour eviter toute corruption SQLite.\r\nCliquez OK apres fermeture ou Annuler.", "SMLPOS ouvert", MessageBoxButtons.OKCancel, MessageBoxIcon.Warning);
            if (res != DialogResult.OK) return false;
            return Process.GetProcessesByName("SMLPOS").Length == 0;
        }

        private async Task CopyKitToUsbAsync()
        {
            var destRoot = backupDirBox.Text;
            if (string.IsNullOrWhiteSpace(destRoot))
            {
                using (var dlg = new FolderBrowserDialog { Description = "Choisissez la cle USB ou le dossier destination pour le kit Seed PC" })
                {
                    if (dlg.ShowDialog(this) != DialogResult.OK) return;
                    destRoot = dlg.SelectedPath;
                    backupDirBox.Text = destRoot;
                }
            }
            SetBusy(true);
            try
            {
                var kitDir = Path.Combine(destRoot, "SMLPOS-TeamSync-Kit-" + Guid.NewGuid().ToString("N"));
                if (new DriveInfo(Path.GetPathRoot(kitDir)).AvailableFreeSpace <
                    new FileInfo(Application.ExecutablePath).Length + new FileInfo(installerPath).Length +
                    new FileInfo(tarballPath).Length + 52428800L)
                    throw new IOException("Espace insuffisant sur la cle.");
                Directory.CreateDirectory(kitDir);
                var wizardExe = Application.ExecutablePath;
                var files = new string[] { wizardExe, installerPath, tarballPath };
                foreach (var srcFile in files)
                {
                    if (!File.Exists(srcFile))
                        throw new FileNotFoundException("Fichier manquant : " + srcFile);
                    var dstFile = Path.Combine(kitDir, Path.GetFileName(srcFile));
                    Log("Copie de " + Path.GetFileName(srcFile) + " -> " + kitDir + " ...");
                    await Task.Run(delegate { File.Copy(srcFile, dstFile, false); });
                    var h1 = await Task.Run(delegate { return Sha256File(srcFile); });
                    var h2 = await Task.Run(delegate { return Sha256File(dstFile); });
                    if (!string.Equals(h1, h2, StringComparison.OrdinalIgnoreCase))
                        throw new InvalidOperationException("Verification SHA-256 echouee pour " + Path.GetFileName(srcFile));
                }
                Log("OK Kit Seed PC pret dans : " + kitDir);
                MessageBox.Show(this, "Kit copie et verifie (SHA-256) dans :\r\n" + kitDir + "\r\n\r\nBranchez la cle sur le Seed PC et ouvrez SMLPOS-TeamSync-Wizard.exe.", "Kit pret", MessageBoxButtons.OK, MessageBoxIcon.Information);
            }
            catch (Exception ex)
            {
                Log("ERREUR copie kit : " + ex.Message);
                MessageBox.Show(this, ex.Message, "Erreur copie kit", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            finally { SetBusy(false); }
        }

        private async Task RunBackupAsync()
        {
            if (string.IsNullOrWhiteSpace(backupDirBox.Text))
            {
                MessageBox.Show(this, "Choisissez d'abord votre cle USB ou dossier externe.", "Sauvegarde", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            if (!EnsureSmlposClosed())
            {
                Log("Sauvegarde annulee : fermez SMLPOS avant de copier smlpos.db.");
                return;
            }
            var src = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "SMLPOS");
            if (!Directory.Exists(src))
            {
                Log("Dossier SMLPOS introuvable : " + src);
                SetBadge(step1Badge, "Introuvable", false);
                return;
            }
            SetBusy(true);
            try
            {
                var srcSize = await Task.Run(delegate { return GetDirectorySize(src); });
                var driveRoot = Path.GetPathRoot(Path.GetFullPath(backupDirBox.Text));
                var drive = new DriveInfo(driveRoot);
                if (drive.AvailableFreeSpace < (srcSize * 2) + (50L * 1024 * 1024))
                    throw new InvalidOperationException("Espace disque insuffisant sur " + driveRoot + " (requis ~" + ((srcSize * 2) / (1024 * 1024) + 50) + " MB).");

                var target = Path.Combine(backupDirBox.Text, "SMLPOS-SeedPC-Backup-" + DateTime.Now.ToString("yyyyMMdd-HHmmss"));
                Log("Copie securisee de " + src + " (" + (srcSize / (1024.0 * 1024.0)).ToString("F1") + " MB) vers " + target + "...");
                await Task.Run(delegate { CopyDirectory(src, target); });

                var srcDb = Path.Combine(src, "smlpos.db");
                var dstDb = Path.Combine(target, "smlpos.db");
                if (!File.Exists(dstDb) || new FileInfo(dstDb).Length == 0)
                    throw new InvalidOperationException("smlpos.db absent ou vide dans la sauvegarde !");

                var srcHash = File.Exists(srcDb) ? await Task.Run(delegate { return Sha256File(srcDb); }) : "";
                var dstHash = await Task.Run(delegate { return Sha256File(dstDb); });
                if (srcHash.Length > 0 && !string.Equals(srcHash, dstHash, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException("Verification SHA-256 echouee : la copie ne correspond pas a la source !");

                var mb = new FileInfo(dstDb).Length / (1024.0 * 1024.0);
                File.WriteAllText(Path.Combine(target, "BACKUP-SHA256.txt"),
                    dstHash + "  smlpos.db (" + mb.ToString("F2") + " MB)\r\nDate: " + DateTime.Now.ToString("O") + "\r\n",
                    Encoding.UTF8);
                Log("OK Sauvegarde verifiee (SHA-256 identique) : " + dstHash);
                SetBadge(step1Badge, "Verifie OK", true);
            }
            catch (Exception ex)
            {
                Log("ERREUR sauvegarde : " + ex.Message);
                SetBadge(step1Badge, "Erreur", false);
                MessageBox.Show(this, ex.Message, "Erreur sauvegarde", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            finally { SetBusy(false); }
        }

        private async Task RunInstallerAsync()
        {
            if (!File.Exists(installerPath))
            {
                MessageBox.Show(this, "Installateur introuvable : " + installerPath, "Erreur", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return;
            }
            if (!EnsureSmlposClosed())
            {
                Log("Installation annulee : fermez SMLPOS d'abord.");
                return;
            }
            SetBusy(true);
            try
            {
                Log("Lancement de " + InstallerName + "...");
                var code = await Task.Run(delegate
                {
                    using (var p = Process.Start(new ProcessStartInfo(installerPath) { UseShellExecute = true }))
                    {
                        p.WaitForExit();
                        return p.ExitCode;
                    }
                });
                if (code == 0)
                {
                    Log("OK Installation SMLPOS terminee (code 0).");
                    SetBadge(step2Badge, "Installe", true);
                }
                else
                {
                    Log("Installateur termine avec code " + code + ".");
                    SetBadge(step2Badge, "Code " + code, false);
                }
            }
            catch (Exception ex)
            {
                Log("ERREUR installation : " + ex.Message);
                SetBadge(step2Badge, "Erreur", false);
            }
            finally { SetBusy(false); }
        }

        private async Task RunHetznerPatchAsync(bool enableInitialSeed)
        {
            var host = sshHostBox.Text.Trim();
            var user = sshUserBox.Text.Trim();
            var key = sshKeyBox.Text.Trim();
            var id = seedIdBox.Text.Trim().ToLowerInvariant();
            var hash = seedHashBox.Text.Trim().ToLowerInvariant();

            if (!HostRegex.IsMatch(host) || !HostRegex.IsMatch(user))
            {
                MessageBox.Show(this, "Hote ou utilisateur SSH invalide.", "Validation", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            if (!File.Exists(key))
            {
                MessageBox.Show(this, "Selectionnez un fichier de cle privee SSH valide (ex: pos_codex).", "Cle SSH", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            if (enableInitialSeed)
            {
                if (!File.Exists(tarballPath))
                {
                    MessageBox.Show(this, "Paquet introuvable : " + tarballPath, "Erreur", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    return;
                }
                if (!Uuid7Regex.IsMatch(id) || !Hex64Regex.IsMatch(hash))
                {
                    MessageBox.Show(this, "Renseignez d'abord l'UUIDv7 et le hash SHA-256 (64 hex) du Seed PC a l'etape 3.", "Identite Seed PC", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    return;
                }
            }

            SetBusy(true);
            try
            {
                var reachable = await Task.Run(delegate { return CheckTcpPort(host, 22, 5000); });
                if (!reachable)
                    throw new InvalidOperationException("Port TCP 22 inaccessible sur " + host + ". Verifiez le reseau / firewall / ban temporaire avant de reessayer.");

                if (enableInitialSeed)
                {
                    Log("Envoi de " + TarballName + " vers " + user + "@" + host + ":/tmp/...");
                    var scpArgs = string.Format("-i \"{0}\" -o BatchMode=yes -o ConnectTimeout=10 \"{1}\" {2}@{3}:/tmp/", key, tarballPath, user, host);
                    var scpCode = await RunProcessWithRetryAsync("scp.exe", scpArgs, 2);
                    if (scpCode != 0) throw new InvalidOperationException("Envoi scp echoue (code " + scpCode + "). Verifiez que votre cle SSH correspond a l'utilisateur '" + user + "'.");

                    Log("Application du patch sur Hetzner (backup PG + migrations + rebuild api)...");
                    var remote = string.Format("rm -rf /tmp/team-sync && mkdir -p /tmp/team-sync && tar -xzf /tmp/{0} -C /tmp/team-sync && bash /tmp/team-sync/apply-team-sync.sh --seed-pc-id {1} --seed-pc-hash {2} --enable-initial-seed", TarballName, id, hash);
                    var sshArgs = string.Format("-i \"{0}\" -o BatchMode=yes -o ConnectTimeout=10 {1}@{2} \"{3}\"", key, user, host, remote);
                    var sshCode = await RunProcessAsync("ssh.exe", sshArgs);
                    if (sshCode != 0) throw new InvalidOperationException("Patch serveur echoue (code " + sshCode + "). Consultez le journal ci-dessus.");

                    Log("OK Serveur Hetzner patche et pret pour le Seed initial !");
                    SetBadge(step4Badge, "Patche OK", true);
                }
                else
                {
                    Log("Verrouillage du Seed sur Hetzner (Team Sync reste actif)...");
                    var sshArgs = string.Format("-i \"{0}\" -o BatchMode=yes -o ConnectTimeout=10 {1}@{2} \"bash /tmp/team-sync/apply-team-sync.sh --lock-seed\"", key, user, host);
                    var sshCode = await RunProcessAsync("ssh.exe", sshArgs);
                    if (sshCode != 0) throw new InvalidOperationException("Verrouillage echoue (code " + sshCode + ").");

                    Log("OK Seed verrouille — Team Sync en production !");
                    SetBadge(step5Badge, "Verrouille OK", true);
                }
            }
            catch (Exception ex)
            {
                Log("ERREUR : " + ex.Message);
                SetBadge(enableInitialSeed ? step4Badge : step5Badge, "Erreur", false);
                MessageBox.Show(this, ex.Message, "Erreur Hetzner", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            finally { SetBusy(false); }
        }

        private async Task CreateAdminUserAsync()
        {
            var host = sshHostBox.Text.Trim();
            var user = sshUserBox.Text.Trim();
            var key = sshKeyBox.Text.Trim();
            var adminUser = adminUserBox.Text.Trim();
            var adminPass = adminPassBox.Text;

            if (!HostRegex.IsMatch(host) || !HostRegex.IsMatch(user) || !File.Exists(key))
            {
                MessageBox.Show(this, "Verifiez l'hote, l'utilisateur et la cle SSH.", "SSH", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            if (!Regex.IsMatch(adminUser, @"^[a-zA-Z0-9_.-]{3,60}$") || adminPass.Length < 12)
            {
                MessageBox.Show(this, "Identifiant admin (3+ car.) et mot de passe d'au moins 12 caracteres requis.", "Compte Admin", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }

            SetBusy(true);
            try
            {
                Log("Creation securisee du compte admin '" + adminUser + "' sur Hetzner (stdin chiffre SSH)...");
                var jsonPayload = "{\"username\":\"" + EscapeJson(adminUser) + "\",\"password\":\"" + EscapeJson(adminPass) + "\",\"role\":\"admin\"}";
                var sshArgs = string.Format("-i \"{0}\" -o BatchMode=yes -o ConnectTimeout=10 {1}@{2} \"cd /opt/pos/staging && docker compose exec -T api node src/admin.ts create-user\"", key, user, host);
                var code = await Task.Run(delegate
                {
                    var psi = new ProcessStartInfo("ssh.exe", sshArgs)
                    {
                        UseShellExecute = false,
                        RedirectStandardInput = true,
                        RedirectStandardOutput = true,
                        RedirectStandardError = true,
                        CreateNoWindow = true
                    };
                    using (var proc = new Process { StartInfo = psi })
                    {
                        proc.OutputDataReceived += delegate(object s, DataReceivedEventArgs e) { if (!string.IsNullOrEmpty(e.Data)) Log(e.Data); };
                        proc.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e) { if (!string.IsNullOrEmpty(e.Data)) Log(e.Data); };
                        proc.Start();
                        proc.BeginOutputReadLine();
                        proc.BeginErrorReadLine();
                        proc.StandardInput.Write(jsonPayload);
                        proc.StandardInput.Close();
                        proc.WaitForExit();
                        return proc.ExitCode;
                    }
                });
                adminPassBox.Text = "";
                if (code == 0)
                {
                    Log("OK Compte admin '" + adminUser + "' cree sur Hetzner !");
                    MessageBox.Show(this, "Compte admin '" + adminUser + "' cree avec succes ! Utilisez-le pour vous connecter sur le Seed PC.", "Admin cree", MessageBoxButtons.OK, MessageBoxIcon.Information);
                }
                else
                {
                    Log("Creation admin echouee (code " + code + ") — le compte existe peut-etre deja.");
                }
            }
            finally { SetBusy(false); }
        }

        private static string EscapeJson(string s)
        {
            return (s ?? "").Replace("\\", "\\\\").Replace("\"", "\\\"");
        }

        private async Task CheckHealthAsync()
        {
            var host = sshHostBox.Text.Trim();
            var user = sshUserBox.Text.Trim();
            var key = sshKeyBox.Text.Trim();
            if (!HostRegex.IsMatch(host) || !HostRegex.IsMatch(user) || !File.Exists(key))
            {
                Log("Renseignez hote, utilisateur et cle SSH valides.");
                return;
            }
            SetBusy(true);
            try
            {
                Log("Controle /health sur Hetzner...");
                var sshArgs = string.Format("-i \"{0}\" -o BatchMode=yes -o ConnectTimeout=8 {1}@{2} \"curl -fsS http://127.0.0.1:13000/health && echo\"", key, user, host);
                var code = await RunProcessAsync("ssh.exe", sshArgs);
                if (code != 0) Log("ERREUR /health (code " + code + ").");
            }
            finally { SetBusy(false); }
        }

        private async Task<int> RunProcessWithRetryAsync(string fileName, string args, int maxAttempts)
        {
            var code = -1;
            for (var attempt = 1; attempt <= maxAttempts; attempt++)
            {
                code = await RunProcessAsync(fileName, args);
                if (code == 0) return 0;
                if (attempt < maxAttempts)
                {
                    Log("Tentative " + attempt + " echouee (code " + code + ") — nouvel essai dans 2 s...");
                    await Task.Delay(2000);
                }
            }
            return code;
        }

        private Task<int> RunProcessAsync(string fileName, string args)
        {
            return Task.Run(delegate
            {
                var psi = new ProcessStartInfo(fileName, args)
                {
                    UseShellExecute = false,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    CreateNoWindow = true
                };
                using (var proc = new Process { StartInfo = psi })
                {
                    proc.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e) { if (!string.IsNullOrEmpty(e.Data)) Log(e.Data); };
                    proc.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e)
                    {
                        if (string.IsNullOrEmpty(e.Data)) return;
                        Log(e.Data);
                        if (e.Data.IndexOf("Permission denied", StringComparison.OrdinalIgnoreCase) >= 0)
                            Log("-> Astuce : verifiez la cle SSH (pos_codex) et l'utilisateur (deploy).");
                        else if (e.Data.IndexOf("timed out", StringComparison.OrdinalIgnoreCase) >= 0)
                            Log("-> Astuce : attendez la fin du ban fail2ban ou verifiez le firewall Hetzner.");
                    };
                    proc.Start();
                    proc.BeginOutputReadLine();
                    proc.BeginErrorReadLine();
                    proc.WaitForExit();
                    return proc.ExitCode;
                }
            });
        }

        private static bool CommandExists(string exe)
        {
            var paths = (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';');
            foreach (var dir in paths)
            {
                if (string.IsNullOrWhiteSpace(dir)) continue;
                try { if (File.Exists(Path.Combine(dir.Trim(), exe))) return true; }
                catch { }
            }
            return false;
        }

        private static bool CheckTcpPort(string host, int port, int timeoutMs)
        {
            try
            {
                using (var client = new TcpClient())
                {
                    var result = client.BeginConnect(host, port, null, null);
                    var ok = result.AsyncWaitHandle.WaitOne(timeoutMs);
                    if (!ok) return false;
                    client.EndConnect(result);
                    return true;
                }
            }
            catch { return false; }
        }

        private static long GetDirectorySize(string dir)
        {
            long total = 0;
            foreach (var file in Directory.GetFiles(dir)) total += new FileInfo(file).Length;
            foreach (var sub in Directory.GetDirectories(dir)) total += GetDirectorySize(sub);
            return total;
        }

        private static void CopyDirectory(string source, string target)
        {
            Directory.CreateDirectory(target);
            foreach (var file in Directory.GetFiles(source))
                File.Copy(file, Path.Combine(target, Path.GetFileName(file)), true);
            foreach (var dir in Directory.GetDirectories(source))
                CopyDirectory(dir, Path.Combine(target, Path.GetFileName(dir)));
        }

        private static string Sha256File(string path)
        {
            using (var sha = SHA256.Create())
            using (var stream = File.OpenRead(path))
            {
                var bytes = sha.ComputeHash(stream);
                var sb = new StringBuilder(bytes.Length * 2);
                foreach (var b in bytes) sb.Append(b.ToString("x2"));
                return sb.ToString();
            }
        }
    }
}
