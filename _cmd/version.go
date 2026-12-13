// version.go propagates koba's version from _cmd/version, its single source,
// into the files that carry a copy of it. Run it from the repository root:
//
//	go run _cmd/version.go          re-sync the copies to _cmd/version
//	go run _cmd/version.go 1.2.3    set the version everywhere
//	go run _cmd/version.go -bump    pick patch/minor/major interactively (Enter = patch)
//	go run _cmd/version.go -auto    raise the patch if v<version> is already tagged, else re-sync
//	go run _cmd/version.go -print   print the version and change nothing
//
// It only writes build/config.yml and frontend/package.json. The platform files
// (build/windows/info.json, Info.plist, ...) are generated from config.yml by
// `wails3 task common:update:build-assets`, and package-lock.json follows
// package.json on the next npm install — neither is written by hand here.
//
// The leading underscore keeps _cmd out of `go build ./...`, so this program is
// not part of koba itself.
package main

import (
	"bufio"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
)

const (
	versionFile = "./_cmd/version"
	configYml   = "./build/config.yml"
	packageJSON = "./frontend/package.json"
)

// Only the value is replaced, keeping the indentation and any trailing comment.
// The line must start with whitespace alone: build/config.yml also holds a
// commented-out `#   version: "0.0.1"` (the iOS example), and matching that one
// would uncomment it into a duplicate key and break the YAML.
var (
	configRg  = regexp.MustCompile(`^(\s*version:\s*")[0-9]+\.[0-9]+\.[0-9]+(".*)$`)
	packageRg = regexp.MustCompile(`^(\s*"version":\s*")[0-9]+\.[0-9]+\.[0-9]+(".*)$`)
)

const inquiry = `
Now Version: %s

  Enter   -> Patch Version
  1:Patch -> %s
  2:Minor -> %s
  3:Major -> %s
  Other   -> Cancel

Please select the upgrade version(1-3)[1]:`

type ver struct {
	major int
	minor int
	patch int
}

func parseVer(v string) *ver {
	rtn := ver{-1, -1, -1}
	vals := strings.Split(v, ".")
	if len(vals) == 3 {
		rtn.major = parseInt(vals[0])
		rtn.minor = parseInt(vals[1])
		rtn.patch = parseInt(vals[2])
	}
	return &rtn
}

func parseInt(v string) int {
	val, err := strconv.Atoi(v)
	if err != nil || val < 0 {
		return -1
	}
	return val
}

func (v ver) addMajor() *ver { return &ver{v.major + 1, 0, 0} }
func (v ver) addMinor() *ver { return &ver{v.major, v.minor + 1, 0} }
func (v ver) addPatch() *ver { return &ver{v.major, v.minor, v.patch + 1} }
func (v ver) String() string { return fmt.Sprintf("%d.%d.%d", v.major, v.minor, v.patch) }
func (v *ver) isError() bool {
	return v == nil || v.major < 0 || v.minor < 0 || v.patch < 0
}

func main() {
	bump := flag.Bool("bump", false, "choose the next version interactively")
	auto := flag.Bool("auto", false, "raise the patch if the current version is already tagged (local:deploy)")
	printVer := flag.Bool("print", false, "print the current version and change nothing")
	flag.Parse()

	// -print touches nothing, so scripts can read the version through it.
	if *printVer {
		v, err := parseVersion()
		if err != nil {
			fmt.Fprintf(os.Stderr, "error: %v\n", err)
			os.Exit(1)
		}
		fmt.Println(v)
		return
	}

	if err := run(flag.Args(), *bump, *auto); err != nil {
		fmt.Fprintf(os.Stderr, "error: %v\n", err)
		os.Exit(1)
	}
	fmt.Println("Success")
}

func run(args []string, bump, auto bool) error {
	now, err := parseVersion()
	if err != nil {
		return err
	}

	var next *ver
	switch {
	case auto:
		// A tag for the current version means it was deployed and nobody
		// raised the version since: take the next patch. Untagged, the
		// version is new (raised by hand, say to a minor) and stays.
		next, err = autoVersion(now)
		if err != nil {
			return err
		}
		if next == nil {
			fmt.Println("Version:", now)
			return write(now)
		}
	case len(args) == 0 && !bump:
		// No argument and no flag: bring the copies back in line with the source.
		fmt.Println("Version:", now)
		return write(now)
	case bump:
		next = inquiryVersion(now)
	default:
		next = parseVer(args[0])
	}
	if next.isError() {
		return fmt.Errorf("input version error")
	}
	fmt.Println("Version:", next)

	// The copies first, and the source only once all of them have been
	// written, so a failure never leaves the source ahead of its copies.
	if err := write(next); err != nil {
		return err
	}
	if err := os.WriteFile(versionFile, []byte(next.String()+"\n"), 0o644); err != nil {
		return err
	}
	fmt.Println("Write:", versionFile)
	return nil
}

// autoVersion is the patch after now when v<now> is tagged, and nil (keep
// now) when it is not. It stops when the next patch is tagged too: version and
// the tags disagree, and going on would leave that tag on an older commit and
// the new build untagged, so the version has to be fixed by hand.
func autoVersion(now *ver) (*ver, error) {
	exists, err := tagExists(now)
	if err != nil || !exists {
		return nil, err
	}
	next := now.addPatch()
	fmt.Printf("Tag v%s exists: bump to %s\n", now, next)

	exists, err = tagExists(next)
	if err != nil {
		return nil, err
	}
	if exists {
		return nil, fmt.Errorf("tag v%s already exists: fix %s by hand", next, versionFile)
	}
	return next, nil
}

func tagExists(v *ver) (bool, error) {
	tag := "v" + v.String()
	out, err := exec.Command("git", "tag", "--list", tag).Output()
	if err != nil {
		return false, fmt.Errorf("git tag --list %s: %w", tag, err)
	}
	return strings.TrimSpace(string(out)) == tag, nil
}

func inquiryVersion(now *ver) *ver {
	major := now.addMajor()
	minor := now.addMinor()
	patch := now.addPatch()
	fmt.Fprintf(os.Stdout, inquiry, now, patch, minor, major)
	scanner := bufio.NewScanner(os.Stdin)
	scanner.Scan()
	switch strings.TrimSpace(scanner.Text()) {
	case "", "1":
		return patch
	case "2":
		return minor
	case "3":
		return major
	}
	return &ver{-1, -1, -1}
}

func parseVersion() (*ver, error) {
	data, err := os.ReadFile(versionFile)
	if err != nil {
		return nil, err
	}
	v := parseVer(strings.TrimSpace(string(data)))
	if v.isError() {
		return nil, fmt.Errorf("invalid version in %s: %q", versionFile, strings.TrimSpace(string(data)))
	}
	return v, nil
}

type op struct {
	path string
	rg   *regexp.Regexp
}

func write(v *ver) error {
	ops := []op{
		{configYml, configRg},
		{packageJSON, packageRg},
	}

	// Every replacement is prepared before anything is written, so a file
	// without a version line fails the run without leaving the others changed.
	outs := make([][]byte, len(ops))
	for i, o := range ops {
		out, err := replaceVersion(o, v)
		if err != nil {
			return err
		}
		outs[i] = out
	}
	for i, o := range ops {
		if err := os.WriteFile(o.path, outs[i], 0o644); err != nil {
			return err
		}
		fmt.Println("Write:", o.path)
	}
	return nil
}

// replaceVersion rewrites the first matching line only, keeping the file's line
// endings (CRLF or LF) as they were.
func replaceVersion(o op, v *ver) ([]byte, error) {
	data, err := os.ReadFile(o.path)
	if err != nil {
		return nil, err
	}
	lines := strings.SplitAfter(string(data), "\n")
	for i, line := range lines {
		body := strings.TrimRight(line, "\r\n")
		if !o.rg.MatchString(body) {
			continue
		}
		eol := line[len(body):]
		lines[i] = o.rg.ReplaceAllString(body, "${1}"+v.String()+"${2}") + eol
		return []byte(strings.Join(lines, "")), nil
	}
	return nil, fmt.Errorf("version line not found: %s", o.path)
}
