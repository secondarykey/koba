//go:build windows

package main

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"image"
	"image/png"
	"runtime"
	"sync"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	modShell32 = windows.NewLazySystemDLL("shell32.dll")
	modUser32  = windows.NewLazySystemDLL("user32.dll")
	modGdi32   = windows.NewLazySystemDLL("gdi32.dll")

	procSHGetFileInfoW = modShell32.NewProc("SHGetFileInfoW")
	procSHGetImageList = modShell32.NewProc("SHGetImageList")
	procGetIconInfo    = modUser32.NewProc("GetIconInfo")
	procGetDC          = modUser32.NewProc("GetDC")
	procReleaseDC      = modUser32.NewProc("ReleaseDC")
	procDestroyIcon    = modUser32.NewProc("DestroyIcon")
	procGetObjectW     = modGdi32.NewProc("GetObjectW")
	procGetDIBits      = modGdi32.NewProc("GetDIBits")
	procDeleteObject   = modGdi32.NewProc("DeleteObject")
)

const (
	shgfiIcon         = 0x000000100
	shgfiLargeIcon    = 0x000000000
	shgfiSysIconIndex = 0x000004000
	ildTransparent    = 0x000000001
	biRGB             = 0
	dibRGBColors      = 0
)

// The shell keeps its icons in four image lists (SHIL_*), each holding artwork
// drawn for one size. SHGetFileInfoW on its own only ever reaches SHIL_LARGE
// (32x32) — the bigger tiers are only available through SHGetImageList.
var shilTiers = []struct {
	shil int // SHIL_* value
	size int // nominal pixel size of that tier
}{
	{1, 16},  // SHIL_SMALL
	{0, 32},  // SHIL_LARGE
	{2, 48},  // SHIL_EXTRALARGE
	{4, 256}, // SHIL_JUMBO
}

// IID_IImageList — {46EB5926-582E-4017-9FDF-E8998DAA0950}
var iidImageList = windows.GUID{
	Data1: 0x46EB5926,
	Data2: 0x582E,
	Data3: 0x4017,
	Data4: [8]byte{0x9F, 0xDF, 0xE8, 0x99, 0x8D, 0xAA, 0x09, 0x50},
}

// iImageList is the COM object SHGetImageList hands back. Only the methods up
// to GetIcon are spelled out; the vtable layout is positional, so the ones
// before it have to be listed even though they are never called.
type iImageList struct {
	vtbl *iImageListVtbl
}

type iImageListVtbl struct {
	QueryInterface  uintptr
	AddRef          uintptr
	Release         uintptr
	Add             uintptr
	ReplaceIcon     uintptr
	SetOverlayImage uintptr
	Replace         uintptr
	AddMasked       uintptr
	Draw            uintptr
	Remove          uintptr
	GetIcon         uintptr
}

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

// shellMu lets one thread at a time ask the shell for an icon. The system
// image list is shared by the whole process, and when two threads resolve
// shortcuts at once the shell hands back artwork with the shortcut arrow
// baked in — for whichever items happened to overlap, so the same shortcut
// came out with the arrow on one start and without it on the next, while its
// neighbour, built the same way, never showed it. koba does overlap: each
// listing call runs on its own goroutine, and the prefetch walk runs beside
// them. Extracting every Apps shortcut on parallel goroutines reproduced the
// arrow on most of them; the same run one at a time, on none.
var shellMu sync.Mutex

// iconForFile returns the file's associated icon as a PNG data URL of size x
// size pixels, suitable for use directly in an <img src>. size is in *device*
// pixels, so a caller drawing at 48 CSS px on a 150% display should ask for 72.
// It uses the Windows shell to resolve the icon (working for both .lnk
// shortcuts and ordinary files).
func iconForFile(path string, size int) (string, error) {
	if size <= 0 {
		size = 32
	}

	// The shell wants COM up on the calling thread; the prefetch walk runs us on a
	// goroutine that has none.
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	if err := windows.CoInitializeEx(0, windows.COINIT_APARTMENTTHREADED); err == nil {
		defer windows.CoUninitialize()
	}

	shellMu.Lock()
	hIcon, err := shellIcon(path, size)
	shellMu.Unlock()
	if err != nil {
		return "", err
	}
	defer procDestroyIcon.Call(uintptr(hIcon))

	img, err := iconToImage(hIcon)
	if err != nil {
		return "", err
	}
	img = trimIcon(img)
	// Only ever scale down. When the shell has nothing bigger than what was
	// asked for, the browser's own smooth upscale beats a box filter's.
	if img.Bounds().Dx() > size {
		img = scaleRGBA(img, size)
	}

	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		return "", err
	}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(buf.Bytes()), nil
}

// shellIcon resolves path to an HICON drawn at the smallest shell tier that is
// still at least size pixels, falling back to SHGetFileInfoW's own 32x32 icon
// when the image list is unavailable. The caller owns the returned handle.
func shellIcon(path string, size int) (windows.Handle, error) {
	p, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return 0, err
	}

	if hIcon, err := imageListIcon(p, size); err == nil {
		return hIcon, nil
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
		return 0, fmt.Errorf("no icon for %s", path)
	}
	return sfi.hIcon, nil
}

// imageListIcon pulls the icon out of the system image list for the tier
// matching size. SHGetFileInfoW hands us only the icon's *index*; the artwork
// itself comes from IImageList::GetIcon.
func imageListIcon(p *uint16, size int) (windows.Handle, error) {
	var sfi shfileinfo
	ret, _, _ := procSHGetFileInfoW.Call(
		uintptr(unsafe.Pointer(p)),
		0,
		uintptr(unsafe.Pointer(&sfi)),
		unsafe.Sizeof(sfi),
		uintptr(shgfiSysIconIndex),
	)
	if ret == 0 {
		return 0, fmt.Errorf("SHGetFileInfoW(SYSICONINDEX) failed")
	}

	var list *iImageList
	hr, _, _ := procSHGetImageList.Call(
		uintptr(shilForSize(size)),
		uintptr(unsafe.Pointer(&iidImageList)),
		uintptr(unsafe.Pointer(&list)),
	)
	if int32(hr) < 0 || list == nil {
		return 0, fmt.Errorf("SHGetImageList failed: 0x%x", hr)
	}
	defer syscall.SyscallN(list.vtbl.Release, uintptr(unsafe.Pointer(list)))

	var hIcon windows.Handle
	hr, _, _ = syscall.SyscallN(
		list.vtbl.GetIcon,
		uintptr(unsafe.Pointer(list)),
		uintptr(sfi.iIcon),
		ildTransparent,
		uintptr(unsafe.Pointer(&hIcon)),
	)
	if int32(hr) < 0 || hIcon == 0 {
		return 0, fmt.Errorf("IImageList::GetIcon failed: 0x%x", hr)
	}
	return hIcon, nil
}

// shilForSize picks the smallest tier that can fill size pixels without being
// blown up; anything past 48 lands on SHIL_JUMBO.
func shilForSize(size int) int {
	for _, tier := range shilTiers {
		if tier.size >= size {
			return tier.shil
		}
	}
	return shilTiers[len(shilTiers)-1].shil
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

// trimIcon crops the canvas back down when the shell had no artwork that large
// to put on it. SHIL_JUMBO always hands back 256x256, but a program that only
// ships a 48x48 icon gets those 48 pixels in the top-left corner and 256x256
// of transparency around them — scaling that whole canvas down would shrink
// the icon to a sixth of its size. Cropping is anchored at the top-left and
// snapped to a standard icon size so the artwork keeps its own padding.
func trimIcon(img *image.RGBA) *image.RGBA {
	w, h := img.Bounds().Dx(), img.Bounds().Dy()
	maxX, maxY := -1, -1
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			if img.Pix[img.PixOffset(x, y)+3] == 0 {
				continue
			}
			if x > maxX {
				maxX = x
			}
			maxY = y
		}
	}
	if maxX < 0 {
		return img // fully transparent; nothing to go on
	}

	need := maxX + 1
	if maxY+1 > need {
		need = maxY + 1
	}
	for _, size := range []int{16, 24, 32, 48, 64, 96, 128} {
		if size >= need && size < w {
			return img.SubImage(image.Rect(0, 0, size, size)).(*image.RGBA)
		}
	}
	return img
}

// scaleRGBA resamples a square icon to size x size by averaging over each
// destination pixel's source area — a box filter, which is what you want for
// the large downscales (256 -> 64) this does most of the time. image.RGBA is
// alpha-premultiplied, so the channels can be averaged directly.
func scaleRGBA(src *image.RGBA, size int) *image.RGBA {
	sw, sh := src.Bounds().Dx(), src.Bounds().Dy()
	dst := image.NewRGBA(image.Rect(0, 0, size, size))
	for dy := 0; dy < size; dy++ {
		y0, y1 := dy*sh/size, (dy+1)*sh/size
		if y1 <= y0 {
			y1 = y0 + 1
		}
		for dx := 0; dx < size; dx++ {
			x0, x1 := dx*sw/size, (dx+1)*sw/size
			if x1 <= x0 {
				x1 = x0 + 1
			}
			var r, g, b, a, n uint32
			for y := y0; y < y1; y++ {
				for x := x0; x < x1; x++ {
					i := src.PixOffset(x, y)
					r += uint32(src.Pix[i+0])
					g += uint32(src.Pix[i+1])
					b += uint32(src.Pix[i+2])
					a += uint32(src.Pix[i+3])
					n++
				}
			}
			o := dst.PixOffset(dx, dy)
			dst.Pix[o+0] = uint8(r / n)
			dst.Pix[o+1] = uint8(g / n)
			dst.Pix[o+2] = uint8(b / n)
			dst.Pix[o+3] = uint8(a / n)
		}
	}
	return dst
}
