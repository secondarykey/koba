// buildinfo.go prints the values to bake into koba at build time, as the -X
// flags of go build's -ldflags. build/<OS>/Taskfile.yml calls it; it writes no
// files. Run it from the repository root:
//
//	go run ./_cmd/buildinfo.go -next -label DEV             wails3 dev
//	go run ./_cmd/buildinfo.go -next -label Local -commit   wails3 build LOCAL=true (local:deploy)
//	go run ./_cmd/buildinfo.go -commit                      release: the commit only
//
// The receiving variables are main.buildVersion, main.buildLabel and
// main.buildCommit (version.go).
//
// A build made on this machine is work towards the next release, not the
// released version itself, so it shows the next version with a label after
// a "+": 0.1.3+DEV / 0.1.3+Local once v0.1.2 is tagged. _cmd/version itself
// is never changed here.
//
// The leading underscore keeps _cmd out of `go build ./...`, so this program is
// not part of koba itself.
package main

import (
	"flag"
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"strings"
)

const buildVersionFile = "./_cmd/version"

func main() {
	var next, commit bool
	var label string
	flag.BoolVar(&next, "next", false, "embed the next version: the patch after version once v+version is tagged")
	flag.StringVar(&label, "label", "", "label appended after a + (DEV / Local)")
	flag.BoolVar(&commit, "commit", false, "embed the commit built from")
	flag.Parse()

	var flags []string
	if next {
		v, err := nextVersion()
		if err != nil {
			fmt.Fprintf(os.Stderr, "buildinfo: %v\n", err)
			os.Exit(1)
		}
		flags = append(flags, "-X main.buildVersion="+v)
	}
	if label != "" {
		flags = append(flags, "-X main.buildLabel="+label)
	}
	if commit {
		// Without git (or outside a repository) nothing is embedded; the build goes on.
		if c := commitID(); c != "" {
			flags = append(flags, "-X main.buildCommit="+c)
		}
	}
	fmt.Print(strings.Join(flags, " "))
}

// nextVersion is version with the patch raised by one when v+version is
// already tagged (released), and version as it is when it is not — so a minor
// raised by hand to 0.2.0 shows as 0.2.0+DEV, not 0.2.1+DEV.
func nextVersion() (string, error) {
	buf, err := os.ReadFile(buildVersionFile)
	if err != nil {
		return "", err
	}
	now := strings.TrimSpace(string(buf))
	vals := strings.Split(now, ".")
	if len(vals) != 3 {
		return "", fmt.Errorf("version format error: %q", now)
	}
	patch, err := strconv.Atoi(vals[2])
	if err != nil {
		return "", fmt.Errorf("patch version not numeric: %q", now)
	}
	if exec.Command("git", "rev-parse", "-q", "--verify", "refs/tags/v"+now).Run() != nil {
		return now, nil
	}
	return fmt.Sprintf("%s.%s.%d", vals[0], vals[1], patch+1), nil
}

// commitID is HEAD's short hash, with -dirty when tracked files have
// uncommitted changes.
func commitID() string {
	out, err := exec.Command("git", "rev-parse", "--short", "HEAD").Output()
	if err != nil {
		return ""
	}
	id := strings.TrimSpace(string(out))
	st, err := exec.Command("git", "status", "--porcelain", "--untracked-files=no").Output()
	if err == nil && len(strings.TrimSpace(string(st))) > 0 {
		id += "-dirty"
	}
	return id
}
