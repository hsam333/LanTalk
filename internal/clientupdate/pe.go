// Package clientupdate shares the exact same PE validation on the host and
// receiving client. No executable is run to discover its metadata.
package clientupdate

import (
	"debug/pe"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"
	"unicode/utf16"
)

const MinSize int64 = 512
const MaxSize int64 = 128 << 20

var invalidPE = errors.New("invalid client PE or version resource")

func InspectPath(path string) (string, string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", "", err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() {
		return "", "", invalidPE
	}
	return Inspect(f, st.Size())
}

func ParseVersion(s string) ([4]uint64, bool) {
	var v [4]uint64
	parts := strings.Split(s, ".")
	if len(parts) != 4 || len(s) > 83 {
		return v, false
	}
	for i, p := range parts {
		if p == "" {
			return v, false
		}
		for _, r := range p {
			if r < '0' || r > '9' {
				return v, false
			}
		}
		n, err := strconv.ParseUint(p, 10, 64)
		if err != nil {
			return v, false
		}
		v[i] = n
	}
	return v, true
}
func Compare(a, b string) (int, bool) {
	av, ok := ParseVersion(a)
	if !ok {
		return 0, false
	}
	bv, ok := ParseVersion(b)
	if !ok {
		return 0, false
	}
	for i, v := range av {
		if v < bv[i] {
			return -1, true
		}
		if v > bv[i] {
			return 1, true
		}
	}
	return 0, true
}
func Filename(v string) string { return "lantalk-desktop-v" + v + ".exe" }

// Walk the resource directory for RT_VERSION rather than accepting arbitrary
// occurrences of the fixed-info signature in a resource or executable.
// All language variants must describe the same file version.
func Inspect(r io.ReaderAt, size int64) (string, string, error) {
	if size < MinSize || size > MaxSize {
		return "", "", invalidPE
	}
	p, err := pe.NewFile(io.NewSectionReader(r, 0, size))
	if err != nil {
		return "", "", err
	}
	defer p.Close()
	var arch string
	switch p.Machine {
	case pe.IMAGE_FILE_MACHINE_AMD64:
		arch = "amd64"
	case pe.IMAGE_FILE_MACHINE_ARM64:
		arch = "arm64"
	default:
		return "", "", invalidPE
	}
	if p.Characteristics&pe.IMAGE_FILE_EXECUTABLE_IMAGE == 0 || p.Characteristics&pe.IMAGE_FILE_DLL != 0 {
		return "", "", invalidPE
	}
	opt, ok := p.OptionalHeader.(*pe.OptionalHeader64)
	if !ok || opt.NumberOfRvaAndSizes <= 2 {
		return "", "", invalidPE
	}
	d := opt.DataDirectory[2]
	s := p.Section(".rsrc")
	if s == nil || d.VirtualAddress < s.VirtualAddress || d.Size < 16 || uint64(s.Offset)+uint64(s.Size) > uint64(size) {
		return "", "", invalidPE
	}
	base := uint64(d.VirtualAddress - s.VirtualAddress)
	if base+uint64(d.Size) > uint64(s.Size) {
		return "", "", invalidPE
	}
	// Directory offsets are relative to resource directory RVA, not raw file.
	resource := io.NewSectionReader(r, int64(s.Offset)+int64(base), int64(d.Size))
	read := func(off uint32, n int) ([]byte, error) {
		if n < 0 || uint64(off)+uint64(n) > uint64(d.Size) {
			return nil, invalidPE
		}
		b := make([]byte, n)
		_, e := resource.ReadAt(b, int64(off))
		return b, e
	}
	entries := func(off uint32) ([][2]uint32, error) {
		h, e := read(off, 16)
		if e != nil {
			return nil, e
		}
		n := int(binary.LittleEndian.Uint16(h[12:])) + int(binary.LittleEndian.Uint16(h[14:]))
		if n == 0 || n > 4096 || uint64(off)+16+uint64(n)*8 > uint64(d.Size) {
			return nil, invalidPE
		}
		b, e := read(off+16, n*8)
		if e != nil {
			return nil, e
		}
		out := make([][2]uint32, n)
		for i := range out {
			out[i] = [2]uint32{binary.LittleEndian.Uint32(b[i*8:]), binary.LittleEndian.Uint32(b[i*8+4:])}
		}
		return out, nil
	}
	root, e := entries(0)
	if e != nil {
		return "", "", e
	}
	const dirBit uint32 = 0x80000000
	version := ""
	count := 0
	for _, typ := range root {
		if typ[0] != 16 {
			continue
		}
		if typ[1]&dirBit == 0 {
			return "", "", invalidPE
		}
		names, e := entries(typ[1] &^ dirBit)
		if e != nil {
			return "", "", e
		}
		for _, name := range names {
			if name[1]&dirBit == 0 {
				return "", "", invalidPE
			}
			langs, e := entries(name[1] &^ dirBit)
			if e != nil {
				return "", "", e
			}
			for _, lang := range langs {
				count++
				if count > 256 || lang[1]&dirBit != 0 {
					return "", "", invalidPE
				}
				record, e := read(lang[1], 16)
				if e != nil {
					return "", "", e
				}
				rva := binary.LittleEndian.Uint32(record)
				n := binary.LittleEndian.Uint32(record[4:])
				if rva < d.VirtualAddress || n < 92 || n > 65535 {
					return "", "", invalidPE
				}
				b, e := read(rva-d.VirtualAddress, int(n))
				if e != nil {
					return "", "", e
				}
				v, e := fixedVersion(b)
				if e != nil || version != "" && v != version {
					return "", "", invalidPE
				}
				version = v
			}
		}
	}
	if version == "" {
		return "", "", invalidPE
	}
	return arch, version, nil
}

func fixedVersion(b []byte) (string, error) {
	if len(b) < 6 {
		return "", invalidPE
	}
	n, vlen, typ := int(binary.LittleEndian.Uint16(b)), int(binary.LittleEndian.Uint16(b[2:])), binary.LittleEndian.Uint16(b[4:])
	if n > len(b) || n < 6 || vlen != 52 || typ != 0 {
		return "", invalidPE
	}
	b = b[:n]
	var key []uint16
	i := 6
	for ; i+2 <= len(b); i += 2 {
		c := binary.LittleEndian.Uint16(b[i:])
		if c == 0 {
			break
		}
		key = append(key, c)
		if len(key) > 32 {
			return "", invalidPE
		}
	}
	if i+2 > len(b) || string(utf16.Decode(key)) != "VS_VERSION_INFO" {
		return "", invalidPE
	}
	i = (i + 2 + 3) &^ 3
	if i+52 > len(b) || binary.LittleEndian.Uint32(b[i:]) != 0xFEEF04BD || binary.LittleEndian.Uint32(b[i+4:]) != 0x00010000 {
		return "", invalidPE
	}
	ms, ls := binary.LittleEndian.Uint32(b[i+8:]), binary.LittleEndian.Uint32(b[i+12:])
	return fmt.Sprintf("%d.%d.%d.%d", ms>>16, ms&65535, ls>>16, ls&65535), nil
}
