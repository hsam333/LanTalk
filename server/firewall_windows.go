//go:build !smoketest

package main

import (
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"unicode/utf16"

	"golang.org/x/sys/windows"
	"localmessenger/discovery"
)

func registerFirewall(port int) string {
	if !interactive() {
		return "Windows 방화벽 등록은 대화형 콘솔에서 실행하세요."
	}
	exe, err := os.Executable()
	if err != nil {
		return fmt.Sprint("Windows 방화벽 등록 실패: ", err)
	}
	systemDir, err := windows.GetSystemDirectory()
	if err != nil {
		return fmt.Sprint("Windows 방화벽 등록 실패: ", err)
	}
	powershell := filepath.Join(systemDir, "WindowsPowerShell", "v1.0", "powershell.exe")
	cmd := exec.Command(powershell, "-NoProfile", "-NonInteractive", "-EncodedCommand",
		firewallCommand(exe, port))
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	if err := cmd.Run(); err != nil {
		var exit *exec.ExitError
		if errors.As(err, &exit) && exit.ExitCode() == int(windows.ERROR_CANCELLED) {
			return "Windows 방화벽 등록을 취소했습니다."
		}
		return fmt.Sprint("Windows 방화벽 등록 실패: ", err)
	}
	return fmt.Sprintf("Windows 방화벽 허용 등록 완료 (TCP %d, UDP %d)", port, discovery.Port)
}

func firewallCommand(exe string, port int) string {
	// Only Base64 and decimal ports are interpolated into the elevated command.
	script := fmt.Sprintf(`
$ErrorActionPreference = 'Stop'
try {
    Import-Module (Join-Path $PSHOME 'Modules\NetSecurity\NetSecurity.psd1')
    $server = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('%s'))
    $desktop = Join-Path (Split-Path -LiteralPath $server) 'lantalk-desktop.exe'
    $programs = @($server)
    if (Test-Path -LiteralPath $desktop -PathType Leaf) { $programs += $desktop }

    function Set-LanTalkRule($displayName, $options) {
        $previous = Get-NetFirewallRule -PolicyStore PersistentStore |
            Where-Object DisplayName -eq $displayName
        New-NetFirewallRule -PolicyStore PersistentStore -DisplayName $displayName -Direction Inbound -Action Allow -Profile Any @options | Out-Null
        if ($previous) { $previous | Remove-NetFirewallRule }
    }

    Set-LanTalkRule 'LanTalk Server (TCP %d)' @{Protocol='TCP'; LocalPort=%d}
    Set-LanTalkRule 'LanTalk Discovery (UDP %d)' @{Protocol='UDP'; LocalPort=%d}
    Set-LanTalkRule 'LanTalk Server App' @{Program=$server}

    Get-NetFirewallRule -PolicyStore PersistentStore | Where-Object Action -eq Block |
        Where-Object {
            $filter = $_ | Get-NetFirewallApplicationFilter
            $filter.Program -and $programs -contains [Environment]::ExpandEnvironmentVariables($filter.Program)
        } | Remove-NetFirewallRule
    exit 0
} catch {
    exit 1
}
`, base64.StdEncoding.EncodeToString([]byte(exe)), port, port, discovery.Port, discovery.Port)
	launcher := fmt.Sprintf(`
$ErrorActionPreference = 'Stop'
try {
    $arguments = '-NoProfile -NonInteractive -EncodedCommand %s'
    $process = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -Verb RunAs -WindowStyle Hidden -ArgumentList $arguments -Wait -PassThru
    exit $process.ExitCode
} catch {
    for ($cause = $_.Exception; $null -ne $cause; $cause = $cause.InnerException) {
        if ($cause -is [ComponentModel.Win32Exception] -and $cause.NativeErrorCode -eq %d) {
            exit %d
        }
    }
    exit 1
}
`, encodeFirewallPowerShell(script), windows.ERROR_CANCELLED, windows.ERROR_CANCELLED)
	return encodeFirewallPowerShell(strings.TrimSpace(launcher))
}

func encodeFirewallPowerShell(script string) string {
	var data []byte
	for _, unit := range utf16.Encode([]rune(script)) {
		data = binary.LittleEndian.AppendUint16(data, unit)
	}
	return base64.StdEncoding.EncodeToString(data)
}
