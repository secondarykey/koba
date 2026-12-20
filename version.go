package main

import (
	_ "embed"
	"strings"
)

// version is _cmd/version, the single source of koba's version (see
// _cmd/build.go, whose versionup and sync propagate it into the build assets).
//
//go:embed _cmd/version
var version string

// Set at build time by `_cmd/build.go ldflags` through -ldflags -X
// (build/<OS>/Taskfile.yml). A release build leaves buildVersion and
// buildLabel empty. -X only reaches plain string variables, so the embedded
// version above is never overwritten: the next version arrives separately.
var (
	buildVersion string // the version being worked towards; empty means version
	buildLabel   string // DEV or Local, appended after a "+"
	buildCommit  string // the commit built from; logged only
)

// displayVersion is the version shown to the user: 0.1.3+DEV under
// `wails3 dev`, 0.1.3+Local for a local install or deploy, and plain 0.1.2
// for a release build. The "+..." part is SemVer build metadata, so anything
// that ever compares versions has to strip it first.
func displayVersion() string {
	v := strings.TrimSpace(version)
	if buildVersion != "" {
		v = buildVersion
	}
	if buildLabel != "" {
		v += "+" + buildLabel
	}
	return v
}
