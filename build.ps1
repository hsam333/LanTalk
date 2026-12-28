param([ValidateSet("amd64","arm64")][string]$Target="amd64")
$ErrorActionPreference="Stop"
. "$PSScriptRoot\env.ps1"
$oldArch=$env:GOARCH
$oldCGO=$env:CGO_ENABLED
Push-Location $PSScriptRoot
try {
 Set-Location frontend
 if (!(Test-Path node_modules)) { npm.cmd ci --no-audit --no-fund; if ($LASTEXITCODE) {throw 'npm ci failed'} }
 .\node_modules\.bin\tsc.cmd --noEmit --target es2022 --module esnext --moduleResolution bundler --jsx react-jsx --skipLibCheck src.tsx
 if ($LASTEXITCODE) {throw 'TypeScript check failed'}
 .\node_modules\.bin\vite.cmd build
 if ($LASTEXITCODE) {throw 'UI build failed'}
 Set-Location $PSScriptRoot
 $env:GOARCH=(go env GOHOSTARCH)
 go run ./tools/resources
 if ($LASTEXITCODE) {throw 'Windows resources failed'}
 $env:GOARCH=$Target
 $env:CGO_ENABLED="0"
 go build -trimpath -o "build/bin/$Target/lantalk-server.exe" ./server
 if ($LASTEXITCODE) {throw 'Server build failed'}
 go build -trimpath -tags "desktop,production,wv2runtime.error" -ldflags "-H windowsgui" -o "build/bin/$Target/lantalk-desktop.exe" ./desktop
 if ($LASTEXITCODE) {throw 'Desktop build failed'}
 $env:GOARCH=(go env GOHOSTARCH)
 $apps=@("build/bin/$Target/lantalk-server.exe","build/bin/$Target/lantalk-desktop.exe")
 go run ./tools/resources @apps
 if ($LASTEXITCODE) {throw 'Icon verification failed'}
 foreach ($app in $apps) {
  if ((Get-Item -LiteralPath $app).VersionInfo.ProductName -ne 'LanTalk') {throw "Product name missing in $app"}
 }
} finally {
 $env:GOARCH=$oldArch
 $env:CGO_ENABLED=$oldCGO
 Pop-Location
}
