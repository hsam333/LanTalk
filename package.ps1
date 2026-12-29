param([switch]$LightOnly,[string]$Cab="$PSScriptRoot\.tools\runtime.cab",[switch]$SkipBuild)
$ErrorActionPreference='Stop'
Push-Location $PSScriptRoot
try {
 if (!$SkipBuild) { .\build.ps1 -Target amd64 }
 Add-Type -AssemblyName System.IO.Compression.FileSystem
 $common=[ordered]@{}
 $release=[regex]::Match((Get-Content -LiteralPath tools\resources\main.go -Raw),'appVersion = "([\d.]+)"').Groups[1].Value
 if (!$release) { throw 'Version not found in tools/resources/main.go' }
 $exes=@("lantalk-desktop-v$release.exe","lantalk-server-v$release.exe")
 foreach ($name in $exes) {
  $common[$name]=(Resolve-Path "build/bin/amd64/$name").Path
 }
 $common['README.md']=(Resolve-Path docs/PHASE21.md).Path
 $common['LanTalk-Firewall.cmd']=(Resolve-Path LanTalk-Firewall.cmd).Path
 $versions=@($common[$exes[0]],$common[$exes[1]] | ForEach-Object { (Get-Item -LiteralPath $_).VersionInfo.ProductVersion } | Select-Object -Unique)
 if ($versions.Count -ne 1 -or $versions[0] -notmatch '^\d+(\.\d+){3}$') { throw ('Unexpected product version: '+($versions -join ', ')) }
 $version=$versions[0]
 if ($version -ne $release) { throw "Executables are $version, sources are $release. Build again." }
 function Write-MessengerPackage([string]$variant) {
  $target=Join-Path $PSScriptRoot "build\bin\lantalk-v$version-x64-$variant.zip"
  $tmp=$target+'.'+[guid]::NewGuid().ToString('N')+'.tmp'
  $zip=[IO.Compression.ZipFile]::Open($tmp,'Create')
  try {
   foreach($name in $common.Keys) {
    [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$common[$name],$name,[IO.Compression.CompressionLevel]::Fastest)
   }
  } finally { $zip.Dispose() }
  Move-Item -LiteralPath $tmp -Destination $target -Force
  Get-FileHash -LiteralPath $target | Format-List Path,Hash
 }
 Write-MessengerPackage light
 if (!$LightOnly) {
  $expected='D54077F554CD2C9091184320396A4264DC21507C21C5985B487287AB9840682A'
  if ((Get-FileHash -LiteralPath $Cab).Hash -ne $expected) { throw 'Unexpected WebView2 x64 CAB hash' }
  $stage=New-Item -ItemType Directory -Path (Join-Path $PSScriptRoot ('.tools\wv-'+$expected.Substring(0,12))) -Force
  $folder=Join-Path $stage.FullName 'Microsoft.WebView2.FixedVersionRuntime.159.0.4402.78.x64'
  $cabPath=(Resolve-Path -LiteralPath $Cab).Path
  expand.exe $cabPath '-F:*' $stage.FullName | Out-Null
  if ($LASTEXITCODE) { throw 'CAB extraction failed' }
  $manifest=Get-ChildItem -LiteralPath $folder -Recurse -Force -File
  if ($manifest.Count -ne 258) { throw 'Unexpected file count in Fixed Version runtime' }
  foreach ($item in $manifest) {
   $entry='WebView2/'+$item.FullName.Substring($folder.Length+1).Replace('\','/')
   $common[$entry]=$item.FullName
  }
  $common['WebView2-Win10.cmd']=(Resolve-Path WebView2-Win10.cmd).Path
  Write-MessengerPackage fixed
 }
} finally { Pop-Location }
