package main

import (
	"errors"
	"testing"
)

func TestDialogPath(t *testing.T) {
	if p, err := dialogPath("", errors.New(dialogCancelledMsg)); p != "" || err != nil {
		t.Errorf("cancelled: got (%q, %v), want (\"\", nil)", p, err)
	}
	if p, err := dialogPath(`C:\a.exe`, nil); p != `C:\a.exe` || err != nil {
		t.Errorf("chosen: got (%q, %v)", p, err)
	}
	other := errors.New("boom")
	if _, err := dialogPath("", other); !errors.Is(err, other) {
		t.Errorf("other errors must pass through: got %v", err)
	}
}

func TestDialogGuard(t *testing.T) {
	var g dialogGuard

	end, ok := g.begin(1)
	if !ok {
		t.Fatal("begin(1) = false, want true")
	}
	if _, ok := g.begin(1); ok {
		t.Error("begin(1) while open = true, want false")
	}
	end2, ok := g.begin(2)
	if !ok {
		t.Fatal("begin(2) = false, want true")
	}
	defer end2()

	end()
	if _, ok := g.begin(1); !ok {
		t.Error("begin(1) after closing = false, want true")
	}
}
