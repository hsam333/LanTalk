// Run from the repository root before compiling the Windows applications.
package main

import (
	"bytes"
	"github.com/tc-hib/winres"
	"github.com/tc-hib/winres/version"
	"os"
)

// The one place the release version is written. build.ps1 and
// scripts/verify.ps1 read it from here.
const appVersion = "0.30.0.0"

func check(err error) {
	if err != nil {
		panic(err)
	}
}
func main() {
	data, err := os.ReadFile("frontend/public/favicon.ico")
	check(err)
	if len(os.Args) > 1 {
		for _, path := range os.Args[1:] {
			verify(path, data)
		}
		return
	}
	icon, err := winres.LoadICO(bytes.NewReader(data))
	check(err)
	for _, app := range []string{"desktop", "server"} {
		var resources winres.ResourceSet
		check(resources.SetIcon(winres.ID(3), icon)) // Wails winc.AppIconID
		var v version.Info
		check(v.Set(version.LangDefault, version.ProductName, "LanTalk"))
		check(v.Set(version.LangDefault, version.FileDescription, "랜톡 (LanTalk) "+app))
		check(v.Set(version.LangDefault, version.OriginalFilename, "lantalk-"+app+"-v"+appVersion+".exe"))
		v.SetFileVersion(appVersion)
		v.SetProductVersion(appVersion)
		resources.SetVersionInfo(v)
		for _, arch := range []winres.Arch{winres.ArchAMD64, winres.ArchARM64} {
			var buf bytes.Buffer
			check(resources.WriteObject(&buf, arch))
			check(os.WriteFile(app+"/lantalk_windows_"+string(arch)+".syso", buf.Bytes(), 0644))
		}
	}
}
