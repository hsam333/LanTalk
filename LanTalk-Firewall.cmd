@echo off
setlocal
set "LT_SELF=%~f0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$t=[IO.File]::ReadAllText($env:LT_SELF); & ([scriptblock]::Create($t.Substring($t.IndexOf('#'+'LANTALK'+'#')))) $env:LT_SELF"
exit /b %ERRORLEVEL%
#LANTALK#
param([string]$Self)
# 랜톡 Windows 방화벽 허용 등록. 같은 폴더의 서버·데스크톱과 data\config.json의 포트를 사용한다.
$ErrorActionPreference='Stop'
function Test-Admin {
 ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}
try {
 if (!(Test-Admin)) {
  # 경로의 괄호·&·작은따옴표가 깨지지 않도록 스크립트 전체를 인코딩해 넘긴다.
  $path=$Self.Replace("'","''")
  $code="try { `$t=[IO.File]::ReadAllText('$path'); & ([scriptblock]::Create(`$t.Substring(`$t.IndexOf('#'+'LANTALK'+'#')))) '$path' } catch { Write-Host `$_; [void](Read-Host 'Enter') }"
  $encoded=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($code))
  Write-Host '관리자 권한을 요청합니다. Windows 확인 창에서 [예]를 누르세요.'
  try {
   $child=Start-Process -FilePath powershell.exe -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand',$encoded -Verb RunAs -Wait -PassThru
  } catch { throw '관리자 권한이 승인되지 않아 등록하지 않았습니다.' }
  exit $child.ExitCode
 }
 $dir=Split-Path -Parent $Self
 $apps=@()
 foreach ($app in @(@('lantalk-server*.exe','LanTalk Server App'),@('lantalk-desktop*.exe','LanTalk Desktop App'))) {
  # 파일 이름에 버전이 붙는다. 여러 판이 있으면 마지막 판이 기본 규칙 이름을 쓴다.
  $files=@(Get-ChildItem -LiteralPath $dir -Filter $app[0] -File | Sort-Object Name -Descending)
  foreach ($file in $files) {
   $name=$app[1]; if ($file.Name -ne $files[0].Name) { $name+=" ($($file.Name))" }
   $apps+=[pscustomobject]@{Path=$file.FullName;Name=$name}
  }
 }
 if (!$apps) { throw 'lantalk-server 실행 파일이 있는 폴더에서 실행하세요. 압축을 먼저 풀어야 합니다.' }
 $port=8443
 $config=Join-Path (Join-Path $dir 'data') 'config.json'
 if (Test-Path -LiteralPath $config) {
  try { $value=([IO.File]::ReadAllText($config) | ConvertFrom-Json).port } catch { throw 'data\config.json을 읽을 수 없습니다. 파일 형식을 확인하세요.' }
  if ($null -ne $value) {
   $port=$value -as [int]
   if (!$port -or $port -lt 1 -or $port -gt 65535) { throw "data\config.json의 포트가 올바르지 않습니다: $value" }
  }
 }
 $blocked=0
 foreach ($filter in @(Get-NetFirewallApplicationFilter)) {
  $program=[Environment]::ExpandEnvironmentVariables([string]$filter.Program)
  if (@($apps | Where-Object { $_.Path -eq $program }).Count) {
   foreach ($rule in @($filter | Get-NetFirewallRule | Where-Object { "$($_.Action)" -eq 'Block' -and "$($_.Direction)" -eq 'Inbound' })) {
    $rule | Remove-NetFirewallRule
    $blocked++
   }
  }
 }
 function Set-Allow([string]$name,[hashtable]$match) {
  Get-NetFirewallRule -DisplayName $name -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  [void](New-NetFirewallRule -DisplayName $name -Direction Inbound -Action Allow -Profile Any @match)
  Write-Host "  허용: $name"
 }
 Write-Host ''
 Set-Allow "LanTalk Server (TCP $port)" @{Protocol='TCP';LocalPort=$port}
 Set-Allow 'LanTalk Discovery (UDP 38443)' @{Protocol='UDP';LocalPort=38443}
 foreach ($app in $apps) { Set-Allow $app.Name @{Program=$app.Path} }
 if ($blocked) { Write-Host "  기존 차단 규칙 ${blocked}개를 정리했습니다." }
 Write-Host ''
 Write-Host "Windows 방화벽 등록을 마쳤습니다. TCP $port, UDP 38443"
 Write-Host '서버 포트를 바꾸거나 폴더를 옮기면 다시 실행하세요.'
 $result=0
} catch {
 Write-Host ''
 Write-Host "방화벽을 등록하지 못했습니다: $($_.Exception.Message)" -ForegroundColor Red
 $result=1
}
[void](Read-Host 'Enter를 누르면 닫힙니다')
exit $result
