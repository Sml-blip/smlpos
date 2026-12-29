param(
  [Parameter(Mandatory = $false)]
  [string]$DestinationRoot = ""
)

$ErrorActionPreference = 'Stop'
$source = Join-Path $env:APPDATA 'SMLPOS'
if (-not (Test-Path $source)) {
  throw "Dossier SMLPOS introuvable dans $source"
}

if ([string]::IsNullOrWhiteSpace($DestinationRoot)) {
  Add-Type -AssemblyName System.Windows.Forms
  $dlg = New-Object System.Windows.Forms.FolderBrowserDialog
  $dlg.Description = "Choisissez votre clé USB ou disque externe pour sauvegarder SMLPOS (Seed PC)"
  if ($dlg.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) {
    throw "Sauvegarde annulée par l'utilisateur."
  }
  $DestinationRoot = $dlg.SelectedPath
}

$stamp = (Get-Date).ToString('yyyyMMdd-HHmmss')
$target = Join-Path $DestinationRoot "SMLPOS-SeedPC-Backup-$stamp"
New-Item -ItemType Directory -Path $target -Force | Out-Null

Write-Host "==> Copie de $source vers $target ..."
Copy-Item -Path (Join-Path $source '*') -Destination $target -Recurse -Force

$dbFile = Join-Path $target 'smlpos.db'
if (-not (Test-Path $dbFile)) {
  throw "smlpos.db absent de la copie : vérifiez le dossier source !"
}

$hash = (Get-FileHash -Path $dbFile -Algorithm SHA256).Hash
$sizeMb = [Math]::Round((Get-Item $dbFile).Length / 1MB, 2)
Set-Content -Path (Join-Path $target 'BACKUP-SHA256.txt') -Value "$hash  smlpos.db ($sizeMb MB)`nDate: $(Get-Date -Format o)" -Encoding UTF8

Write-Host "SAUVEGARDE OK : $target"
Write-Host "smlpos.db ($sizeMb MB) SHA-256 : $hash"
Write-Host "Vous pouvez maintenant installer SMLPOS-v1.9.1039-TeamSync-Setup.exe sur le Seed PC."
