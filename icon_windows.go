//go:build windows

package main

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"image"
	"image/png"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	modShell32 = windows.NewLazySystemDLL("shell32.dll")
	modUser32  = windows.NewLazySystemDLL("user32.dll")
	modGdi32   = windows.NewLazySystemDLL("gdi32.dll")

	procSHGetFileInfoW = modShell32.NewProc("SHGetFileInfoW")
	procGetIconInfo    = modUser32.NewProc("GetIconInfo")
	procGetDC          = modUser32.NewProc("GetDC")
	procReleaseDC      = modUser32.NewProc("ReleaseDC")
	procDestroyIcon    = modUser32.NewProc("DestroyIcon")
	procGetObjectW     = modGdi32.NewProc("GetObjectW")
	procGetDIBits      = modGdi32.NewProc("GetDIBits")
	procDeleteObject   = modGdi32.NewProc("DeleteObject")
)

const (
	shgfiIcon      = 0x000000100
	shgfiLargeIcon = 0x000000000
	biRGB          = 0
	dibRGBColors   = 0
)

type shfileinfo struct {
	hIcon         windows.Handle
	iIcon         int32
	dwAttributes  uint32
	szDisplayName [260]uint16
	szTypeName    [80]uint16
}

type iconinfo struct {
	fIcon    int32
	xHotspot uint32
	yHotspot uint32
	hbmMask  windows.Handle
	hbmColor windows.Handle
}

type bitmap struct {
	bmType       int32
	bmWidth      int32
	bmHeight     int32
	bmWidthBytes int32
	bmPlanes     uint16
	bmBitsPixel  uint16
	bmBits       uintptr
}

type bitmapinfoheader struct {
	biSize          uint32
	biWidth         int32
	biHeight        int32
	biPlanes        uint16
	biBitCount      uint16
	biCompression   uint32
	biSizeImage     uint32
	biXPelsPerMeter int32
	biYPelsPerMeter int32
	biClrUsed       uint32
	biClrImportant  uint32
}

// iconForFile returns the file's associated icon as a PNG data URL, suitable
// for use directly in an <img src>. It uses the Windows shell to resolve the
// icon (working for both .lnk shortcuts and ordinary files).
func iconForFile(path string) (string, error) {
	p, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return "", err
	}

	var sfi shfileinfo
	ret, _, _ := procSHGetFileInfoW.Call(
		uintptr(unsafe.Pointer(p)),
		0,
		uintptr(unsafe.Pointer(&sfi)),
		unsafe.Sizeof(sfi),
		uintptr(shgfiIcon|shgfiLargeIcon),
	)
	if ret == 0 || sfi.hIcon == 0 {
		return "", fmt.Errorf("no icon for %s", path)
	}
	defer procDestroyIcon.Call(uintptr(sfi.hIcon))

	img, err := iconToImage(sfi.hIcon)
	if err != nil {
		return "", err
	}

	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		return "", err
	}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(buf.Bytes()), nil
}

// iconToImage rasterises an HICON into an RGBA image via its colour bitmap.
func iconToImage(hIcon windows.Handle) (*image.RGBA, error) {
	var ii iconinfo
	if ret, _, _ := procGetIconInfo.Call(uintptr(hIcon), uintptr(unsafe.Pointer(&ii))); ret == 0 {
		return nil, fmt.Errorf("GetIconInfo failed")
	}
	defer procDeleteObject.Call(uintptr(ii.hbmColor))
	defer procDeleteObject.Call(uintptr(ii.hbmMask))

	var bmp bitmap
	if ret, _, _ := procGetObjectW.Call(uintptr(ii.hbmColor), unsafe.Sizeof(bmp), uintptr(unsafe.Pointer(&bmp))); ret == 0 {
		return nil, fmt.Errorf("GetObject failed")
	}
	w, h := int(bmp.bmWidth), int(bmp.bmHeight)
	if w <= 0 || h <= 0 {
		return nil, fmt.Errorf("invalid icon size %dx%d", w, h)
	}

	hdc, _, _ := procGetDC.Call(0)
	if hdc == 0 {
		return nil, fmt.Errorf("GetDC failed")
	}
	defer procReleaseDC.Call(0, hdc)

	bih := bitmapinfoheader{
		biSize:        uint32(unsafe.Sizeof(bitmapinfoheader{})),
		biWidth:       int32(w),
		biHeight:      -int32(h), // negative height => top-down rows
		biPlanes:      1,
		biBitCount:    32,
		biCompression: biRGB,
	}
	buf := make([]byte, w*h*4)
	ret, _, _ := procGetDIBits.Call(
		hdc,
		uintptr(ii.hbmColor),
		0,
		uintptr(h),
		uintptr(unsafe.Pointer(&buf[0])),
		uintptr(unsafe.Pointer(&bih)),
		dibRGBColors,
	)
	if ret == 0 {
		return nil, fmt.Errorf("GetDIBits failed")
	}

	// Some (older) icons return a colour bitmap with a fully zero alpha channel.
	// Detect that case and treat the icon as opaque instead of invisible.
	hasAlpha := false
	for i := 0; i < w*h; i++ {
		if buf[i*4+3] != 0 {
			hasAlpha = true
			break
		}
	}

	// GetDIBits gives BGRA; convert to the RGBA layout image.RGBA expects.
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for i := 0; i < w*h; i++ {
		b, g, r, a := buf[i*4+0], buf[i*4+1], buf[i*4+2], buf[i*4+3]
		if !hasAlpha {
			a = 255
		}
		img.Pix[i*4+0] = r
		img.Pix[i*4+1] = g
		img.Pix[i*4+2] = b
		img.Pix[i*4+3] = a
	}
	return img, nil
}
