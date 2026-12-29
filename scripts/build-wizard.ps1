param(
  [Parameter(Mandatory = $true)][string]$EnrollKeyPath,
  [string]$Out = ''
)
# Builds the WPF wizard, embedding the one-time restricted enrollment key (never committed to git).
$ErrorActionPreference = 'Stop'
if (-not $Out) {
  $Out = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\dist-team-sync\SMLPOS-TeamSync-Wizard.exe'))
}
$src = Join-Path $PSScriptRoot 'TeamSyncWizard.cs'
$b64 = [Convert]::ToBase64String([System.IO.File]::ReadAllBytes($EnrollKeyPath))
$tmp = Join-Path $env:TEMP ('TeamSyncWizard-' + [guid]::NewGuid().ToString('N') + '.cs')
(Get-Content $src -Raw).Replace('__ENROLL_KEY_B64__', $b64) | Set-Content -Path $tmp -Encoding UTF8
$fw = "$env:windir\Microsoft.NET\Framework64\v4.0.30319"
$wpf = "$fw\WPF"
& "$fw\csc.exe" /nologo /target:winexe /optimize+ /platform:anycpu "/out:$Out" `
  "/r:$fw\System.dll" "/r:$fw\System.Core.dll" "/r:$fw\System.Xaml.dll" "/r:$fw\System.Drawing.dll" "/r:$fw\System.Windows.Forms.dll" `
  "/r:$wpf\PresentationFramework.dll" "/r:$wpf\PresentationCore.dll" "/r:$wpf\WindowsBase.dll" $tmp
$code = $LASTEXITCODE
Remove-Item $tmp -Force
if ($code -ne 0) { exit $code }
Write-Host "BUILT $Out"

