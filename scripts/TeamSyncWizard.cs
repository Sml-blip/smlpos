using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Markup;
using System.Windows.Media;
using System.Windows.Threading;

namespace SmlposTeamSyncWizard
{
    internal static class Program
    {
        [STAThread]
        private static void Main()
        {
            var app = new Application();
            app.Run(new WizardWindow().Window);
        }
    }

    internal sealed class WizardWindow
    {
        // Restricted one-time key (forced command on server: status / enroll / create-admin / lock-seed only).
        private const string EnrollKeyB64 = "__ENROLL_KEY_B64__";
        private const string Host = "2.28.64.69";
        private const string RemoteUser = "deploy";
        private const string InstallerName = "SMLPOS-v1.9.1039-TeamSync-Setup.exe";
        private const string ApiHealthUrl = "https://api.pos.sml.boutique/health";

        private static readonly Regex Uuid7 = new Regex(@"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-7[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}", RegexOptions.Compiled);
        private static readonly Regex Hex64 = new Regex(@"\b[0-9a-fA-F]{64}\b", RegexOptions.Compiled);

        private const string Xaml = @"
<Window xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation'
        xmlns:x='http://schemas.microsoft.com/winfx/2006/xaml'
        Title='SMLPOS Team Sync' Width='1040' Height='740' MinWidth='940' MinHeight='680'
        WindowStartupLocation='CenterScreen' Background='#FCF8FF'
        FontFamily='Segoe UI Variable Display, Segoe UI' FontSize='14' UseLayoutRounding='True'>
  <Window.Resources>
    <Style x:Key='Pill' TargetType='Button'>
      <Setter Property='Background' Value='#65528D'/>
      <Setter Property='Foreground' Value='White'/>
      <Setter Property='FontWeight' Value='SemiBold'/>
      <Setter Property='FontSize' Value='15'/>
      <Setter Property='Cursor' Value='Hand'/>
      <Setter Property='Template'>
        <Setter.Value>
          <ControlTemplate TargetType='Button'>
            <Border x:Name='bd' Background='{TemplateBinding Background}' CornerRadius='28' Padding='34,15'>
              <ContentPresenter HorizontalAlignment='Center' VerticalAlignment='Center'/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property='IsMouseOver' Value='True'><Setter TargetName='bd' Property='Opacity' Value='0.92'/></Trigger>
              <Trigger Property='IsEnabled' Value='False'><Setter TargetName='bd' Property='Opacity' Value='0.35'/></Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key='Tonal' TargetType='Button' BasedOn='{StaticResource Pill}'>
      <Setter Property='Background' Value='#EADDFF'/>
      <Setter Property='Foreground' Value='#241A33'/>
    </Style>
    <Style x:Key='TextBtn' TargetType='Button'>
      <Setter Property='Foreground' Value='#65528D'/>
      <Setter Property='FontWeight' Value='SemiBold'/>
      <Setter Property='Cursor' Value='Hand'/>
      <Setter Property='Template'>
        <Setter.Value>
          <ControlTemplate TargetType='Button'>
            <Border x:Name='bd' Background='Transparent' CornerRadius='22' Padding='20,12'>
              <ContentPresenter HorizontalAlignment='Center' VerticalAlignment='Center'/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property='IsMouseOver' Value='True'><Setter TargetName='bd' Property='Background' Value='#F3ECFF'/></Trigger>
              <Trigger Property='IsEnabled' Value='False'><Setter TargetName='bd' Property='Opacity' Value='0.35'/></Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key='Field' TargetType='Control'>
      <Setter Property='Background' Value='#F7F2FA'/>
      <Setter Property='Foreground' Value='#241A33'/>
      <Setter Property='FontSize' Value='15'/>
      <Setter Property='Padding' Value='16,12'/>
      <Setter Property='BorderThickness' Value='0'/>
    </Style>
    <ControlTemplate x:Key='FieldTpl' TargetType='Control'>
      <Border Background='{TemplateBinding Background}' CornerRadius='16' BorderBrush='#CAC4D0' BorderThickness='1' Padding='{TemplateBinding Padding}'>
        <ScrollViewer x:Name='PART_ContentHost' VerticalAlignment='Center'/>
      </Border>
    </ControlTemplate>
  </Window.Resources>

  <Grid Margin='22'>
    <Grid.ColumnDefinitions>
      <ColumnDefinition Width='290'/>
      <ColumnDefinition Width='*'/>
    </Grid.ColumnDefinitions>

    <!-- Left rail -->
    <Border Grid.Column='0' Background='#EADDFF' CornerRadius='36' Padding='26' Margin='0,0,18,0'>
      <StackPanel>
        <Border Width='56' Height='56' CornerRadius='20' Background='#65528D' HorizontalAlignment='Left'>
          <TextBlock Text='S' Foreground='White' FontSize='28' FontWeight='Bold' HorizontalAlignment='Center' VerticalAlignment='Center'/>
        </Border>
        <TextBlock Text='SMLPOS Team Sync' FontSize='22' FontWeight='Bold' Foreground='#241A33' Margin='0,16,0,2'/>
        <TextBlock Text='Assistant du Seed PC' FontSize='13' Foreground='#5F5370' Margin='0,0,0,26'/>
        <StackPanel x:Name='Rail'/>
      </StackPanel>
    </Border>

    <!-- Right content -->
    <Grid Grid.Column='1'>
      <Grid.RowDefinitions>
        <RowDefinition Height='*'/>
        <RowDefinition Height='Auto'/>
      </Grid.RowDefinitions>
      <Border Grid.Row='0' Background='White' CornerRadius='36' Padding='40,34,40,28' BorderBrush='#E6DEF2' BorderThickness='1'>
        <Grid>
          <Grid.RowDefinitions>
            <RowDefinition Height='Auto'/>
            <RowDefinition Height='*'/>
            <RowDefinition Height='Auto'/>
          </Grid.RowDefinitions>
          <StackPanel Grid.Row='0'>
            <TextBlock x:Name='Title' FontSize='32' FontWeight='Bold' Foreground='#241A33' TextWrapping='Wrap'/>
            <TextBlock x:Name='Subtitle' FontSize='15' Foreground='#5F5370' TextWrapping='Wrap' Margin='0,8,0,20'/>
          </StackPanel>
          <ScrollViewer Grid.Row='1' VerticalScrollBarVisibility='Auto'>
            <Grid>
              <StackPanel x:Name='P0'/>
              <StackPanel x:Name='P1'/>
              <StackPanel x:Name='P2'/>
              <StackPanel x:Name='P3'/>
              <StackPanel x:Name='P4'/>
              <StackPanel x:Name='P5'/>
            </Grid>
          </ScrollViewer>
          <Grid Grid.Row='2' Margin='0,18,0,0'>
            <Grid.ColumnDefinitions>
              <ColumnDefinition Width='*'/>
              <ColumnDefinition Width='Auto'/>
              <ColumnDefinition Width='Auto'/>
            </Grid.ColumnDefinitions>
            <TextBlock x:Name='Status' Grid.Column='0' VerticalAlignment='Center' FontSize='13' Foreground='#5F5370' TextWrapping='Wrap' Margin='0,0,16,0'/>
            <Button x:Name='BtnSecondary' Grid.Column='1' Style='{StaticResource TextBtn}' Margin='0,0,8,0'/>
            <Button x:Name='BtnPrimary' Grid.Column='2' Style='{StaticResource Pill}'/>
          </Grid>
        </Grid>
      </Border>
      <Expander Grid.Row='1' Header='Details techniques' Margin='10,10,10,0' Foreground='#5F5370'>
        <TextBox x:Name='LogBox' Height='130' IsReadOnly='True' TextWrapping='Wrap' VerticalScrollBarVisibility='Auto'
                 Background='#1A1426' Foreground='#E4F4EC' FontFamily='Consolas' FontSize='12' Padding='10' Margin='0,8,0,0'/>
      </Expander>
    </Grid>
  </Grid>
</Window>";

        public Window Window { get; private set; }

        private readonly string baseDir = AppDomain.CurrentDomain.BaseDirectory;
        private string installerPath { get { return Path.Combine(baseDir, InstallerName); } }

        private int step;
        private bool busy;
        private bool backupOk, installOk;
        private string seedId = "", seedHash = "";
        private string adminUser = "", adminPass = "";
        private string backupTarget = "";

        private TextBlock title, subtitle, status;
        private Button btnPrimary, btnSecondary;
        private TextBox logBox;
        private readonly List<StackPanel> panels = new List<StackPanel>();
        private readonly List<Border> railCircles = new List<Border>();
        private readonly List<TextBlock> railTexts = new List<TextBlock>();
        private readonly List<TextBlock> checkRows = new List<TextBlock>();
        private ComboBox cmbDrive;
        private TextBlock backupInfo, installInfo, identityChip, seedInfo, doneInfo;
        private TextBox txtAdmin;
        private PasswordBox pwdAdmin;
        private TextBlock pwdHint;
        private ProgressBar progress;
        private DispatcherTimer clipTimer;

        private static readonly string[] StepNames = { "Controle", "Sauvegarde", "Installation", "Activation", "Seed", "Termine" };

        public WizardWindow()
        {
            Window = (Window)XamlReader.Parse(Xaml);
            title = (TextBlock)Window.FindName("Title");
            subtitle = (TextBlock)Window.FindName("Subtitle");
            status = (TextBlock)Window.FindName("Status");
            btnPrimary = (Button)Window.FindName("BtnPrimary");
            btnSecondary = (Button)Window.FindName("BtnSecondary");
            logBox = (TextBox)Window.FindName("LogBox");
            for (var i = 0; i < 6; i++) panels.Add((StackPanel)Window.FindName("P" + i));

            BuildRail((StackPanel)Window.FindName("Rail"));
            BuildPanels();

            btnPrimary.Click += async delegate { await OnPrimary(); };
            btnSecondary.Click += async delegate { await OnSecondary(); };

            clipTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(900) };
            clipTimer.Tick += delegate { WatchClipboard(); };
            clipTimer.Start();

            Window.Loaded += async delegate { Show(0); await RunChecksAsync(); };
            Window.Closed += delegate { CleanupKey(); };
        }

        // ---------- UI builders ----------
        private void BuildRail(StackPanel rail)
        {
            for (var i = 0; i < StepNames.Length; i++)
            {
                var row = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 0, 0, 14) };
                var circle = new Border { Width = 36, Height = 36, CornerRadius = new CornerRadius(18), Background = Brush("#F3ECFF") };
                var num = new TextBlock { Text = (i + 1).ToString(), HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center, FontWeight = FontWeights.Bold, Foreground = Brush("#5F5370") };
                circle.Child = num;
                var label = new TextBlock { Text = StepNames[i], VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(14, 0, 0, 0), FontSize = 15, Foreground = Brush("#5F5370") };
                row.Children.Add(circle);
                row.Children.Add(label);
                rail.Children.Add(row);
                railCircles.Add(circle);
                railTexts.Add(label);
            }
        }

        private TextBlock Para(string text, double size = 15, string color = "#241A33", bool bold = false, double bottom = 10)
        {
            return new TextBlock { Text = text, FontSize = size, Foreground = Brush(color), TextWrapping = TextWrapping.Wrap, FontWeight = bold ? FontWeights.SemiBold : FontWeights.Normal, Margin = new Thickness(0, 0, 0, bottom) };
        }

        private Border Card(string bg, UIElement child)
        {
            return new Border { Background = Brush(bg), CornerRadius = new CornerRadius(24), Padding = new Thickness(20, 16, 20, 16), Margin = new Thickness(0, 0, 0, 12), Child = child };
        }

        private StackPanel NumberedSteps(params string[] lines)
        {
            var sp = new StackPanel();
            for (var i = 0; i < lines.Length; i++)
            {
                var row = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 0, 0, 8) };
                var c = new Border { Width = 26, Height = 26, CornerRadius = new CornerRadius(13), Background = Brush("#65528D"), VerticalAlignment = VerticalAlignment.Top };
                c.Child = new TextBlock { Text = (i + 1).ToString(), Foreground = Brushes.White, FontWeight = FontWeights.Bold, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center, FontSize = 12 };
                var t = new TextBlock { Text = lines[i], Margin = new Thickness(12, 2, 0, 0), TextWrapping = TextWrapping.Wrap, MaxWidth = 560, FontSize = 14, Foreground = Brush("#241A33") };
                row.Children.Add(c);
                row.Children.Add(t);
                sp.Children.Add(row);
            }
            return sp;
        }

        private void BuildPanels()
        {
            // P0: checks
            var checks = new[] { "Installateur SMLPOS present", "SMLPOS ferme", "OpenSSH Windows disponible", "Serveur Hetzner joignable", "API api.pos.sml.boutique en ligne" };
            var stack0 = new StackPanel();
            foreach (var c in checks)
            {
                var row = new Grid { Margin = new Thickness(0, 0, 0, 10) };
                row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(34) });
                row.ColumnDefinitions.Add(new ColumnDefinition());
                var glyph = new TextBlock { Text = "...", FontSize = 18, Foreground = Brush("#5F5370"), VerticalAlignment = VerticalAlignment.Center };
                var lbl = new TextBlock { Text = c, FontSize = 15, VerticalAlignment = VerticalAlignment.Center, Foreground = Brush("#241A33") };
                Grid.SetColumn(lbl, 1);
                row.Children.Add(glyph);
                row.Children.Add(lbl);
                stack0.Children.Add(row);
                checkRows.Add(glyph);
            }
            panels[0].Children.Add(Card("#F7F2FA", stack0));
            panels[0].Children.Add(Para("Fermez SMLPOS pendant la sauvegarde et l'installation (2 a 3 minutes). Vos donnees ne sont jamais supprimees.", 13, "#5F5370"));

            // P1: backup
            panels[1].Children.Add(Para("Choisissez ou copier votre base. La copie est verifiee par empreinte SHA-256.", 15, "#241A33", false, 14));
            cmbDrive = new ComboBox { FontSize = 15, Padding = new Thickness(12, 10, 12, 10), MaxWidth = 520, HorizontalAlignment = HorizontalAlignment.Left, Margin = new Thickness(0, 0, 0, 14) };
            panels[1].Children.Add(cmbDrive);
            backupInfo = Para("", 13, "#5F5370");
            panels[1].Children.Add(Card("#F7F2FA", backupInfo));

            // P2: install
            panels[2].Children.Add(Para("SMLPOS Team Sync v1.9.1039 remplace votre version actuelle. Vos ventes, produits et reglages sont conserves.", 15, "#241A33", false, 14));
            progress = new ProgressBar { IsIndeterminate = true, Height = 8, Visibility = Visibility.Collapsed, Margin = new Thickness(0, 0, 0, 12), Foreground = Brush("#65528D"), Background = Brush("#EADDFF") };
            panels[2].Children.Add(progress);
            installInfo = Para("", 13, "#5F5370");
            panels[2].Children.Add(Card("#F7F2FA", installInfo));

            // P3: activation
            panels[3].Children.Add(Card("#EADDFF", NumberedSteps(
                "Cliquez 'Ouvrir SMLPOS' ci-dessous.",
                "Dans SMLPOS : Parametres -> Equipe & Sync -> 'Preparer & copier commande Seed PC'.",
                "C'est tout : l'assistant detecte automatiquement l'identite copiee.")));
            identityChip = Para("En attente de la commande copiee...", 14, "#5F5370", true, 12);
            panels[3].Children.Add(Card("#F7F2FA", identityChip));
            panels[3].Children.Add(Para("Compte administrateur (a creer une seule fois)", 14, "#241A33", true, 6));
            var form = new Grid { Margin = new Thickness(0, 0, 0, 6) };
            form.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            form.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(14) });
            form.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1.4, GridUnitType.Star) });
            txtAdmin = new TextBox { Text = "hamdi" };
            txtAdmin.Style = (Style)Window.Resources["Field"];
            txtAdmin.Template = (ControlTemplate)Window.Resources["FieldTpl"];
            pwdAdmin = new PasswordBox();
            pwdAdmin.Style = (Style)Window.Resources["Field"];
            pwdAdmin.Template = (ControlTemplate)Window.Resources["FieldTpl"];
            Grid.SetColumn(pwdAdmin, 2);
            form.Children.Add(txtAdmin);
            form.Children.Add(pwdAdmin);
            panels[3].Children.Add(form);
            var genBtn = new Button { Content = "Generer un mot de passe fort", Style = (Style)Window.Resources["Tonal"], HorizontalAlignment = HorizontalAlignment.Left, Margin = new Thickness(0, 4, 0, 6) };
            genBtn.Padding = new Thickness(0);
            genBtn.Click += delegate { GeneratePassword(); };
            panels[3].Children.Add(genBtn);
            pwdHint = Para("12 caracteres minimum. Notez-le : vous l'utiliserez pour vous connecter dans SMLPOS.", 12, "#5F5370");
            panels[3].Children.Add(pwdHint);
            pwdAdmin.PasswordChanged += delegate { UpdatePrimaryEnabled(); };
            txtAdmin.TextChanged += delegate { UpdatePrimaryEnabled(); };

            // P4: seed
            panels[4].Children.Add(Card("#EADDFF", NumberedSteps(
                "Dans SMLPOS : Parametres -> Equipe & Sync -> Synchronisation, connectez-vous avec le compte cree.",
                "Cliquez 'Sauvegarde et controle' et verifiez que vos totaux correspondent a la boutique.",
                "Confirmez en tapant SEED puis lancez l'envoi. Attendez 'Termine'.",
                "Revenez ici et cliquez 'Verrouiller'.")));
            seedInfo = Para("", 13, "#5F5370");
            panels[4].Children.Add(seedInfo);

            // P5: done
            doneInfo = Para("", 15, "#241A33");
            panels[5].Children.Add(Card("#C9EBDF", doneInfo));
            panels[5].Children.Add(Para("Pour ajouter un 2eme PC ou un telephone : Parametres -> Equipe & Sync -> Inviter. Un code a 6 caracteres suffit, puis cliquez Autoriser dans la popup du Seed PC.", 14, "#241A33"));
        }

        // ---------- navigation ----------
        private static SolidColorBrush Brush(string hex)
        {
            return (SolidColorBrush)new BrushConverter().ConvertFromString(hex);
        }

        private void Show(int s)
        {
            step = s;
            for (var i = 0; i < panels.Count; i++) panels[i].Visibility = i == s ? Visibility.Visible : Visibility.Collapsed;
            for (var i = 0; i < railCircles.Count; i++)
            {
                var tb = (TextBlock)railCircles[i].Child;
                if (i < s) { railCircles[i].Background = Brush("#C9EBDF"); tb.Text = "\u2713"; tb.Foreground = Brush("#14452F"); railTexts[i].Foreground = Brush("#14452F"); }
                else if (i == s) { railCircles[i].Background = Brush("#65528D"); tb.Text = (i + 1).ToString(); tb.Foreground = Brushes.White; railTexts[i].Foreground = Brush("#241A33"); railTexts[i].FontWeight = FontWeights.Bold; }
                else { railCircles[i].Background = Brush("#F3ECFF"); tb.Text = (i + 1).ToString(); tb.Foreground = Brush("#5F5370"); railTexts[i].Foreground = Brush("#5F5370"); railTexts[i].FontWeight = FontWeights.Normal; }
            }
            btnSecondary.Visibility = Visibility.Visible;
            btnPrimary.Visibility = Visibility.Visible;
            status.Text = "";
            switch (s)
            {
                case 0:
                    title.Text = "Bienvenue";
                    subtitle.Text = "On verifie que tout est pret. Rien n'est modifie pour l'instant.";
                    btnPrimary.Content = "Commencer";
                    btnSecondary.Content = "Relancer le controle";
                    break;
                case 1:
                    title.Text = "Sauvegarde de securite";
                    subtitle.Text = "Votre base %APPDATA%\\SMLPOS est copiee sur une cle USB ou un disque externe.";
                    btnPrimary.Content = "Sauvegarder maintenant";
                    btnSecondary.Content = "Autre dossier...";
                    RefreshDrives();
                    break;
                case 2:
                    title.Text = "Installer Team Sync";
                    subtitle.Text = "Mise a jour de SMLPOS sur ce Seed PC.";
                    btnPrimary.Content = "Installer SMLPOS";
                    btnSecondary.Content = "Deja installe, continuer";
                    break;
                case 3:
                    title.Text = "Activer la synchronisation";
                    subtitle.Text = "Le serveur reconnait ce PC comme Seed PC et cree votre compte administrateur.";
                    btnPrimary.Content = "Activer sur le serveur";
                    btnSecondary.Content = "Ouvrir SMLPOS";
                    UpdatePrimaryEnabled();
                    break;
                case 4:
                    title.Text = "Envoyer vos donnees (Seed)";
                    subtitle.Text = "Une seule fois : vos produits, clients et historique sont envoyes au serveur.";
                    btnPrimary.Content = "Seed termine, verrouiller";
                    btnSecondary.Content = "Ouvrir SMLPOS";
                    break;
                case 5:
                    title.Text = "Synchronisation active";
                    subtitle.Text = "Votre Seed PC est le poste principal de l'equipe.";
                    btnPrimary.Content = "Fermer";
                    btnSecondary.Visibility = Visibility.Collapsed;
                    doneInfo.Text = "Le Seed est verrouille et la cle d'activation a ete supprimee du serveur.\r\nVotre compte administrateur : " + adminUser;
                    break;
            }
            if (s != 3) btnPrimary.IsEnabled = true;
        }

        private async Task OnPrimary()
        {
            if (busy) return;
            switch (step)
            {
                case 0:
                    if (!File.Exists(installerPath)) { Say("Installateur introuvable a cote de cet assistant."); return; }
                    Show(1); break;
                case 1: await DoBackup(); break;
                case 2: await DoInstall(); break;
                case 3: await DoActivate(); break;
                case 4: await DoLock(); break;
                case 5: Window.Close(); break;
            }
        }

        private async Task OnSecondary()
        {
            if (busy) return;
            switch (step)
            {
                case 0: await RunChecksAsync(); break;
                case 1:
                    using (var dlg = new System.Windows.Forms.FolderBrowserDialog { Description = "Choisissez le dossier de sauvegarde" })
                    {
                        if (dlg.ShowDialog() == System.Windows.Forms.DialogResult.OK) { backupTarget = dlg.SelectedPath; cmbDrive.Items.Insert(0, backupTarget); cmbDrive.SelectedIndex = 0; }
                    }
                    break;
                case 2: Show(3); break;
                case 3: case 4: OpenSmlpos(); break;
            }
        }

        private void Say(string text) { status.Text = text; Log(text); }
        private void Log(string line)
        {
            Window.Dispatcher.BeginInvoke(new Action(delegate { logBox.AppendText("[" + DateTime.Now.ToString("HH:mm:ss") + "] " + line + "\r\n"); logBox.ScrollToEnd(); }));
        }
        private void SetBusy(bool b)
        {
            busy = b;
            btnPrimary.IsEnabled = !b;
            btnSecondary.IsEnabled = !b;
            if (!b && step == 3) UpdatePrimaryEnabled();
        }

        // ---------- step 0 ----------
        private void MarkCheck(int i, bool ok, bool warn = false)
        {
            checkRows[i].Text = ok ? "\u2713" : (warn ? "!" : "\u2717");
            checkRows[i].Foreground = Brush(ok ? "#1E6B47" : (warn ? "#9A5B00" : "#A12B2B"));
        }

        private async Task RunChecksAsync()
        {
            SetBusy(true);
            try
            {
                foreach (var g in checkRows) { g.Text = "..."; g.Foreground = Brush("#5F5370"); }
                MarkCheck(0, File.Exists(installerPath));
                MarkCheck(1, Process.GetProcessesByName("SMLPOS").Length == 0, true);
                MarkCheck(2, FindOnPath("ssh.exe"));
                var reachable = await Task.Run(delegate { return TcpOpen(Host, 22, 4000); });
                MarkCheck(3, reachable);
                var api = await Task.Run(delegate { return HttpOk(ApiHealthUrl); });
                MarkCheck(4, api);
                Say(reachable && api ? "Tout est pret." : "Un point demande attention : voir les icones ci-dessus.");
            }
            finally { SetBusy(false); }
        }

        // ---------- step 1 ----------
        private void RefreshDrives()
        {
            cmbDrive.Items.Clear();
            foreach (var d in DriveInfo.GetDrives())
            {
                try
                {
                    if (d.IsReady && d.DriveType == DriveType.Removable)
                        cmbDrive.Items.Add(d.Name + "  (" + (d.AvailableFreeSpace / (1024L * 1024 * 1024)) + " Go libres)");
                }
                catch { }
            }
            foreach (var d in DriveInfo.GetDrives())
            {
                try
                {
                    if (d.IsReady && d.DriveType == DriveType.Fixed && !d.Name.StartsWith("C", StringComparison.OrdinalIgnoreCase))
                        cmbDrive.Items.Add(d.Name + "  (disque, " + (d.AvailableFreeSpace / (1024L * 1024 * 1024)) + " Go libres)");
                }
                catch { }
            }
            if (cmbDrive.Items.Count > 0) cmbDrive.SelectedIndex = 0;
            backupInfo.Text = cmbDrive.Items.Count > 0 ? "Cle USB detectee. Cliquez 'Sauvegarder maintenant'." : "Aucune cle USB detectee. Branchez-la ou choisissez 'Autre dossier...'.";
        }

        private async Task DoBackup()
        {
            var sel = cmbDrive.SelectedItem as string;
            if (string.IsNullOrWhiteSpace(sel)) { Say("Choisissez une destination de sauvegarde."); return; }
            var dest = sel.Contains("  (") ? sel.Substring(0, sel.IndexOf("  (", StringComparison.Ordinal)) : sel;
            if (Process.GetProcessesByName("SMLPOS").Length > 0)
            {
                Say("Fermez SMLPOS d'abord, puis recliquez.");
                MessageBox.Show(Window, "SMLPOS est ouvert. Fermez-le pour copier la base sans risque.", "SMLPOS ouvert", MessageBoxButton.OK, MessageBoxImage.Warning);
                return;
            }
            var src = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "SMLPOS");
            if (!Directory.Exists(src)) { backupOk = true; backupInfo.Text = "Aucune base SMLPOS trouvee sur ce PC : sauvegarde ignoree."; Say("Pas de donnees locales a sauvegarder."); Show(2); return; }
            SetBusy(true);
            try
            {
                var size = await Task.Run(delegate { return DirSize(src); });
                var drive = new DriveInfo(Path.GetPathRoot(Path.GetFullPath(dest)));
                if (drive.AvailableFreeSpace < size * 2 + 50L * 1024 * 1024) throw new InvalidOperationException("Espace insuffisant sur " + drive.Name);
                var target = Path.Combine(dest, "SMLPOS-SeedPC-Backup-" + DateTime.Now.ToString("yyyyMMdd-HHmmss"));
                Say("Copie en cours (" + (size / (1024.0 * 1024.0)).ToString("F0") + " Mo)...");
                await Task.Run(delegate { CopyDir(src, target); });
                var srcDb = Path.Combine(src, "smlpos.db");
                var dstDb = Path.Combine(target, "smlpos.db");
                if (File.Exists(srcDb))
                {
                    if (!File.Exists(dstDb) || new FileInfo(dstDb).Length == 0) throw new InvalidOperationException("smlpos.db absent ou vide dans la copie.");
                    var h1 = await Task.Run(delegate { return Sha256(srcDb); });
                    var h2 = await Task.Run(delegate { return Sha256(dstDb); });
                    if (h1 != h2) throw new InvalidOperationException("Verification SHA-256 echouee.");
                    File.WriteAllText(Path.Combine(target, "BACKUP-SHA256.txt"), h2 + "  smlpos.db\r\n", Encoding.UTF8);
                    backupInfo.Text = "Sauvegarde verifiee : " + target + "\r\nSHA-256 " + h2.Substring(0, 24) + "...";
                }
                backupOk = true;
                Say("Sauvegarde verifiee.");
                Show(2);
            }
            catch (Exception ex) { Say("Erreur sauvegarde : " + ex.Message); backupInfo.Text = "Echec : " + ex.Message; }
            finally { SetBusy(false); }
        }

        // ---------- step 2 ----------
        private async Task DoInstall()
        {
            if (Process.GetProcessesByName("SMLPOS").Length > 0) { Say("Fermez SMLPOS d'abord, puis recliquez."); return; }
            SetBusy(true);
            progress.Visibility = Visibility.Visible;
            try
            {
                installInfo.Text = "Installation en cours... suivez la fenetre de l'installateur.";
                var code = await Task.Run(delegate
                {
                    using (var p = Process.Start(new ProcessStartInfo(installerPath) { UseShellExecute = true }))
                    {
                        p.WaitForExit();
                        return p.ExitCode;
                    }
                });
                if (code == 0) { installOk = true; Say("SMLPOS Team Sync installe."); Show(3); }
                else { installInfo.Text = "L'installateur s'est termine avec le code " + code + ". Reessayez."; Say("Installation non terminee (code " + code + ")."); }
            }
            catch (Exception ex) { Say("Erreur installation : " + ex.Message); installInfo.Text = "Echec : " + ex.Message; }
            finally { progress.Visibility = Visibility.Collapsed; SetBusy(false); }
        }

        // ---------- step 3 ----------
        private string FindSmlpos()
        {
            var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            var cands = new[]
            {
                Path.Combine(local, "Programs", "SMLPOS", "SMLPOS.exe"),
                Path.Combine(local, "Programs", "smlpos", "SMLPOS.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "SMLPOS", "SMLPOS.exe")
            };
            return cands.FirstOrDefault(File.Exists);
        }

        private void OpenSmlpos()
        {
            var exe = FindSmlpos();
            if (exe == null) { Say("SMLPOS introuvable : ouvrez-le depuis le menu Demarrer."); return; }
            try { Process.Start(new ProcessStartInfo(exe) { UseShellExecute = true }); Say("SMLPOS ouvert."); }
            catch (Exception ex) { Say("Impossible d'ouvrir SMLPOS : " + ex.Message); }
        }

        private void WatchClipboard()
        {
            if (step != 3 || busy) return;
            string text;
            try { text = Clipboard.ContainsText() ? Clipboard.GetText() : ""; } catch { return; }
            if (string.IsNullOrEmpty(text)) return;
            var id = Uuid7.Match(text);
            var h = Hex64.Match(text);
            if (id.Success && h.Success)
            {
                var newId = id.Value.ToLowerInvariant();
                var newHash = h.Value.ToLowerInvariant();
                if (newId != seedId || newHash != seedHash)
                {
                    seedId = newId; seedHash = newHash;
                    identityChip.Text = "\u2713 Seed PC detecte : " + seedId.Substring(0, 8) + "...";
                    identityChip.Foreground = Brush("#1E6B47");
                    Log("Identite Seed PC detectee automatiquement.");
                    UpdatePrimaryEnabled();
                }
            }
        }

        private void GeneratePassword()
        {
            const string alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
            var bytes = new byte[16];
            using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(bytes);
            var pw = new string(bytes.Select(b => alphabet[b % alphabet.Length]).ToArray());
            pwdAdmin.Password = pw;
            try { Clipboard.SetText(pw); } catch { }
            pwdHint.Text = "Mot de passe genere et copie : " + pw + "  (notez-le maintenant)";
        }

        private void UpdatePrimaryEnabled()
        {
            if (step != 3 || btnPrimary == null) return;
            var ok = !busy && seedId.Length > 0 && Regex.IsMatch(txtAdmin.Text.Trim(), @"^[a-zA-Z0-9_.-]{3,60}$") && pwdAdmin.Password.Length >= 12;
            btnPrimary.IsEnabled = ok;
        }

        private async Task DoActivate()
        {
            adminUser = txtAdmin.Text.Trim();
            adminPass = pwdAdmin.Password;
            SetBusy(true);
            try
            {
                Say("Contact du serveur...");
                var st = await Gate("status", null);
                if (st.Item1 != 0) throw new InvalidOperationException("Serveur injoignable : " + st.Item2.Trim());
                var info = ParseStatus(st.Item2);
                Log("Etat serveur : " + st.Item2.Trim());

                if (info["pc3"] == "none")
                {
                    Say("Enregistrement de ce Seed PC...");
                    var r = await Gate("enroll " + seedId + " " + seedHash, null);
                    if (r.Item1 != 0 || !r.Item2.Contains("ENROLLED")) throw new InvalidOperationException("Enregistrement refuse : " + r.Item2.Trim());
                }
                else if (info["pc3"] != seedId)
                {
                    throw new InvalidOperationException("Un autre Seed PC est deja enregistre sur ce serveur.");
                }
                else Log("Ce Seed PC est deja enregistre.");

                if (info["users"] == "0")
                {
                    Say("Creation du compte administrateur...");
                    var json = "{\"username\":\"" + JsonEsc(adminUser) + "\",\"password\":\"" + JsonEsc(adminPass) + "\",\"role\":\"admin\"}";
                    var r = await Gate("create-admin", json);
                    if (r.Item1 != 0 || !r.Item2.Contains("ADMIN_CREATED")) throw new InvalidOperationException("Creation du compte refusee : " + r.Item2.Trim());
                }
                else Log("Un compte existe deja : creation ignoree.");

                adminPass = "";
                pwdAdmin.Password = "";
                seedInfo.Text = "Serveur pret. Connectez-vous dans SMLPOS avec l'identifiant : " + adminUser + "\r\nServeur : https://api.pos.sml.boutique";
                Say("Synchronisation activee cote serveur.");
                Show(4);
            }
            catch (Exception ex) { Say("Erreur : " + ex.Message); MessageBox.Show(Window, ex.Message, "Activation", MessageBoxButton.OK, MessageBoxImage.Error); }
            finally { SetBusy(false); }
        }

        // ---------- step 4 ----------
        private async Task DoLock()
        {
            var ans = MessageBox.Show(Window, "Avez-vous vu le message 'Termine' pour l'envoi du Seed dans SMLPOS ?\r\n\r\nLe verrouillage ferme l'import initial et supprime la cle d'activation du serveur.", "Verrouiller le Seed", MessageBoxButton.YesNo, MessageBoxImage.Question);
            if (ans != MessageBoxResult.Yes) return;
            SetBusy(true);
            try
            {
                Say("Verrouillage du Seed...");
                var r = await Gate("lock-seed", null);
                if (r.Item1 != 0 || !r.Item2.Contains("SEED_LOCKED")) throw new InvalidOperationException(r.Item2.Trim());
                Say("Seed verrouille.");
                Show(5);
            }
            catch (Exception ex) { Say("Erreur : " + ex.Message); }
            finally { SetBusy(false); }
        }

        // ---------- server gate ----------
        private string keyPath;
        private void CleanupKey()
        {
            try { if (keyPath != null && File.Exists(keyPath)) File.Delete(keyPath); } catch { }
        }

        private string EnsureKey()
        {
            if (keyPath != null && File.Exists(keyPath)) return keyPath;
            keyPath = Path.Combine(Path.GetTempPath(), "smlpos-enroll-" + Guid.NewGuid().ToString("N") + ".key");
            File.WriteAllBytes(keyPath, Convert.FromBase64String(EnrollKeyB64));
            var user = Environment.UserName;
            RunSync("icacls.exe", "\"" + keyPath + "\" /inheritance:r /grant:r \"" + user + ":(R)\"", null);
            return keyPath;
        }

        private Task<Tuple<int, string>> Gate(string command, string stdin)
        {
            return Task.Run(delegate
            {
                var key = EnsureKey();
                var args = "-i \"" + key + "\" -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=12 " + RemoteUser + "@" + Host + " \"" + command + "\"";
                return RunSync("ssh.exe", args, stdin);
            });
        }

        private static Dictionary<string, string> ParseStatus(string text)
        {
            var d = new Dictionary<string, string> { { "pc3", "none" }, { "users", "0" }, { "seed", "false" }, { "health", "down" } };
            foreach (Match m in Regex.Matches(text, @"(\w+)=(\S+)")) d[m.Groups[1].Value] = m.Groups[2].Value;
            return d;
        }

        private Tuple<int, string> RunSync(string file, string args, string stdin)
        {
            var psi = new ProcessStartInfo(file, args) { UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true, RedirectStandardInput = stdin != null, CreateNoWindow = true };
            using (var p = Process.Start(psi))
            {
                if (stdin != null) { p.StandardInput.Write(stdin); p.StandardInput.Close(); }
                var outTask = p.StandardOutput.ReadToEndAsync();
                var errTask = p.StandardError.ReadToEndAsync();
                p.WaitForExit();
                var text = outTask.Result + (string.IsNullOrWhiteSpace(errTask.Result) ? "" : "\n" + errTask.Result);
                return Tuple.Create(p.ExitCode, text);
            }
        }

        // ---------- helpers ----------
        private static string JsonEsc(string s) { return (s ?? "").Replace("\\", "\\\\").Replace("\"", "\\\""); }
        private static bool FindOnPath(string exe)
        {
            foreach (var dir in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';'))
            {
                try { if (!string.IsNullOrWhiteSpace(dir) && File.Exists(Path.Combine(dir.Trim(), exe))) return true; } catch { }
            }
            return false;
        }
        private static bool TcpOpen(string host, int port, int ms)
        {
            try
            {
                using (var c = new TcpClient())
                {
                    var r = c.BeginConnect(host, port, null, null);
                    if (!r.AsyncWaitHandle.WaitOne(ms)) return false;
                    c.EndConnect(r);
                    return true;
                }
            }
            catch { return false; }
        }
        private static bool HttpOk(string url)
        {
            try
            {
                ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072 | SecurityProtocolType.Tls;
                var req = (HttpWebRequest)WebRequest.Create(url);
                req.Timeout = 6000;
                using (var resp = (HttpWebResponse)req.GetResponse()) return (int)resp.StatusCode == 200;
            }
            catch { return false; }
        }
        private static long DirSize(string dir)
        {
            long t = 0;
            foreach (var f in Directory.GetFiles(dir)) t += new FileInfo(f).Length;
            foreach (var d in Directory.GetDirectories(dir)) t += DirSize(d);
            return t;
        }
        private static void CopyDir(string s, string t)
        {
            Directory.CreateDirectory(t);
            foreach (var f in Directory.GetFiles(s)) File.Copy(f, Path.Combine(t, Path.GetFileName(f)), true);
            foreach (var d in Directory.GetDirectories(s)) CopyDir(d, Path.Combine(t, Path.GetFileName(d)));
        }
        private static string Sha256(string path)
        {
            using (var sha = SHA256.Create())
            using (var fs = File.OpenRead(path))
            {
                var b = sha.ComputeHash(fs);
                var sb = new StringBuilder();
                foreach (var x in b) sb.Append(x.ToString("x2"));
                return sb.ToString();
            }
        }
    }
}

