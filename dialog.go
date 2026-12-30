package main

import "sync"

// dialogCancelledMsg is what Wails returns on Windows when a file dialog is
// cancelled (internal/go-common-file-dialog/cfd.ErrorCancelled). The package is
// internal, so errors.Is cannot be used.
const dialogCancelledMsg = "cancelled by user"

// dialogPath turns a cancelled file dialog into ("", nil), which is what macOS
// and Linux already return. Every file dialog result goes through it.
func dialogPath(path string, err error) (string, error) {
	if err != nil && err.Error() == dialogCancelledMsg {
		return "", nil
	}
	return path, err
}

// dialogGuard keeps one window from opening several dialogs. The zero value is
// ready to use.
//
// An attached dialog blocks its parent window only once it is on screen; clicks
// made between the first press and that moment would open a second one.
type dialogGuard struct {
	opened sync.Map // key: window ID
}

// begin reports whether windowID may open a dialog now. When ok, call end after
// the dialog has closed.
func (g *dialogGuard) begin(windowID uint) (end func(), ok bool) {
	if _, loaded := g.opened.LoadOrStore(windowID, struct{}{}); loaded {
		return nil, false
	}
	return func() { g.opened.Delete(windowID) }, true
}
