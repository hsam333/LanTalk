package main

import (
	"bytes"
	"encoding/binary"
	"fmt"
	"image/png"
	"os"

	"github.com/tc-hib/winres"
)

// Verify the linked PE, including the RT_ICON entries referenced by Wails.
func verify(path string, ico []byte) {
	f, err := os.Open(path)
	check(err)
	defer f.Close()
	rs, err := winres.LoadFromEXE(f)
	check(err)
	group := rs.Get(winres.RT_GROUP_ICON, winres.ID(3), 0)
	le := binary.LittleEndian
	if len(group) != 6+14*6 || le.Uint16(group[4:]) != 6 {
		panic(path + ": invalid icon group")
	}
	seen := map[int]bool{}
	for i := 0; i < 6; i++ {
		entry := group[6+i*14:]
		data := rs.Get(winres.RT_ICON, winres.ID(le.Uint16(entry[12:])), 0)
		img, err := png.Decode(bytes.NewReader(data))
		check(err)
		n := img.Bounds().Dx()
		_, _, _, edge := img.At(0, 0).RGBA()
		_, _, _, center := img.At(n/2, n/2).RGBA()
		if img.Bounds().Dy() != n || entry[0] != byte(n) || entry[1] != byte(n) || edge != 0 || center != 65535 || !bytes.Contains(ico, data) {
			panic(path + ": invalid icon")
		}
		seen[n] = true
	}
	for _, n := range []int{16, 24, 32, 48, 64, 256} {
		if !seen[n] {
			panic(fmt.Sprintf("%s: missing %dpx", path, n))
		}
	}
	fmt.Println(path, "icon group 3 PASS")
}
