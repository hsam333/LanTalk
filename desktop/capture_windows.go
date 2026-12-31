package main

import (
	"bytes"
	"encoding/base64"
	"errors"
	"image"
	"image/png"
	"runtime"
	"time"
	"unsafe"

	wails "github.com/wailsapp/wails/v2/pkg/runtime"
	"golang.org/x/sys/windows"
)

type CaptureResult struct {
	DataURL string `json:"data_url"`
	Width   int    `json:"width"`
	Height  int    `json:"height"`
}

var (
	captureGDI          = windows.NewLazySystemDLL("gdi32.dll")
	captureDPI          = user32.NewProc("SetThreadDpiAwarenessContext")
	captureMetric       = user32.NewProc("GetSystemMetrics")
	captureDC           = user32.NewProc("GetDC")
	releaseCaptureDC    = user32.NewProc("ReleaseDC")
	createMemoryDC      = captureGDI.NewProc("CreateCompatibleDC")
	deleteMemoryDC      = captureGDI.NewProc("DeleteDC")
	createCaptureBitmap = captureGDI.NewProc("CreateCompatibleBitmap")
	selectCaptureObject = captureGDI.NewProc("SelectObject")
	deleteCaptureObject = captureGDI.NewProc("DeleteObject")
	copyScreen          = captureGDI.NewProc("BitBlt")
	readBitmap          = captureGDI.NewProc("GetDIBits")
	captureFailed       = errors.New("화면을 캡처하지 못했습니다.")
	captureLimit        = errors.New("화면 캡처 해상도 한도를 초과했습니다.")
)

func validCaptureSize(w, h int) bool {
	return w >= 1 && h >= 1 && w <= 16384 && h <= 16384 && int64(w)*int64(h) <= 64000000
}

// The caller owns the top-down DIB. Reuse it in place to avoid a second
// full-size pixel buffer. GDI's unused fourth byte is not an alpha channel.
func bgraToPNG(bgra []byte, w, h int) ([]byte, error) {
	if !validCaptureSize(w, h) {
		return nil, captureLimit
	}
	if len(bgra) != 4*w*h {
		return nil, captureFailed
	}
	for i := 0; i < len(bgra); i += 4 {
		bgra[i], bgra[i+2], bgra[i+3] = bgra[i+2], bgra[i], 255
	}
	img := &image.RGBA{Pix: bgra, Stride: 4 * w, Rect: image.Rect(0, 0, w, h)}
	var buf bytes.Buffer
	encoder := png.Encoder{CompressionLevel: png.BestSpeed}
	if err := encoder.Encode(&buf, img); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

type screenPixels struct {
	data          []byte
	width, height int
}

func readVirtualScreen() (screenPixels, error) {
	// DC ownership and DPI awareness are thread-local. Restore both before
	// returning the OS thread to the scheduler, including on GDI failures.
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	if captureDPI.Find() == nil {
		previous, _, _ := captureDPI.Call(^uintptr(3)) // PER_MONITOR_AWARE_V2 (-4)
		if previous == 0 {
			previous, _, _ = captureDPI.Call(^uintptr(2)) // v1 (-3)
		}
		if previous != 0 {
			defer captureDPI.Call(previous)
		}
	}
	metric := func(index uintptr) int {
		value, _, _ := captureMetric.Call(index)
		return int(int32(value)) // Monitors left of or above primary have negative origins.
	}
	x, y, w, h := metric(76), metric(77), metric(78), metric(79)
	if !validCaptureSize(w, h) {
		return screenPixels{}, captureLimit
	}
	dc, _, _ := captureDC.Call(0)
	if dc == 0 {
		return screenPixels{}, captureFailed
	}
	defer releaseCaptureDC.Call(0, dc)
	return captureRegion(dc, x, y, w, h)
}

// The source DC and physical bounds are supplied by the caller. Tests use
// an offscreen source so that no desktop content enters the test process.
func captureRegion(dc uintptr, x, y, w, h int) (screenPixels, error) {
	bitmap, _, _ := createCaptureBitmap.Call(dc, uintptr(w), uintptr(h))
	if bitmap == 0 {
		return screenPixels{}, captureFailed
	}
	defer deleteCaptureObject.Call(bitmap)
	// Destroy the memory DC first even if reselection fails.
	mem, _, _ := createMemoryDC.Call(dc)
	if mem == 0 {
		return screenPixels{}, captureFailed
	}
	defer deleteMemoryDC.Call(mem)
	old, _, _ := selectCaptureObject.Call(mem, bitmap)
	if old == 0 || old == ^uintptr(0) {
		return screenPixels{}, captureFailed
	}
	const srccopy, captureblt = 0x00CC0020, 0x40000000
	copied, _, _ := copyScreen.Call(mem, 0, 0, uintptr(w), uintptr(h), dc, uintptr(x), uintptr(y), srccopy|captureblt)
	// GetDIBits requires a deselected bitmap.
	restored, _, _ := selectCaptureObject.Call(mem, old)
	if restored == 0 || restored == ^uintptr(0) {
		return screenPixels{}, captureFailed
	}
	if copied == 0 {
		return screenPixels{}, captureFailed
	}
	var info struct {
		Size                         uint32
		Width, Height                int32
		Planes, BitCount             uint16
		Compression, SizeImage       uint32
		XPelsPerMeter, YPelsPerMeter int32
		ClrUsed, ClrImportant        uint32
	}
	info.Size = uint32(unsafe.Sizeof(info))
	info.Width, info.Height = int32(w), -int32(h)
	info.Planes, info.BitCount = 1, 32
	pixels := make([]byte, 4*w*h)
	lines, _, _ := readBitmap.Call(dc, bitmap, 0, uintptr(h), uintptr(unsafe.Pointer(&pixels[0])), uintptr(unsafe.Pointer(&info)), 0)
	if lines != uintptr(h) {
		return screenPixels{}, captureFailed
	}
	return screenPixels{pixels, w, h}, nil
}

func (c *Client) captureFrame(hide bool) (screenPixels, error) {
	if testOptions != nil {
		// Smoke runs must never capture a real desktop or change window visibility.
		return screenPixels{[]byte{0, 0, 0, 0, 255, 255, 255, 0, 255, 255, 255, 0, 0, 0, 0, 0}, 2, 2}, nil
	}
	if hide && c.ctx != nil {
		// restoreInstance includes WindowShow, unminimize and foreground handling.
		defer restoreInstance(c.ctx, instanceName(c.popout))
		wails.WindowHide(c.ctx)
		time.Sleep(260 * time.Millisecond)
	}
	return readVirtualScreen()
}

func (c *Client) CaptureScreen(hideWindow bool) (CaptureResult, error) {
	if !c.captureMu.TryLock() {
		return CaptureResult{}, errors.New("이미 화면 캡처가 진행 중입니다.")
	}
	defer c.captureMu.Unlock()
	t, err := c.transfer()
	if err != nil {
		return CaptureResult{}, err
	}
	frame, err := c.captureFrame(hideWindow)
	if err != nil {
		return CaptureResult{}, err
	}
	data, err := bgraToPNG(frame.data, frame.width, frame.height)
	if err != nil {
		return CaptureResult{}, err
	}
	if !c.current(t) {
		return CaptureResult{}, errors.New("연결이 변경됐습니다")
	}
	return CaptureResult{DataURL: "data:image/png;base64," + base64.StdEncoding.EncodeToString(data), Width: frame.width, Height: frame.height}, nil
}
