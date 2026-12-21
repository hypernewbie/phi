//go:build darwin

package server

import (
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"io"
	"os"
	"os/exec"
	"strings"
	"sync"
	"time"
)

const darwinSystemPreferencesPlist = "/Library/Preferences/SystemConfiguration/preferences.plist"

var errDarwinBinaryPlist = errors.New("binary plist")

type darwinHostnameCache struct {
	mu             sync.Mutex
	valid          bool
	hasStat        bool
	modTime        time.Time
	size           int64
	fallbackAt     time.Time
	staticHostName string
	localHostName  string
}

var darwinHostCache darwinHostnameCache

// systemHostname returns the Mac's configured hostname without letting
// transient DHCP reverse-DNS PTR records (e.g. unknown<mac>.attlocal.net)
// replace the machine's LocalHostName when no static HostName is set.
func systemHostname() string {
	staticHost, localHost := readDarwinConfiguredHostnames()
	kernelHost, _ := os.Hostname()
	return resolveDarwinHostname(staticHost, localHost, kernelHost)
}

func resolveDarwinHostname(staticHostName, localHostName, kernelHostname string) string {
	if s := strings.TrimSpace(staticHostName); s != "" {
		return s
	}
	if l := strings.TrimSpace(localHostName); l != "" {
		lower := strings.ToLower(l)
		if strings.HasSuffix(lower, ".local") || strings.HasSuffix(lower, ".local.") {
			return l
		}
		return l + ".local"
	}
	if k := strings.TrimSpace(kernelHostname); k != "" {
		return k
	}
	return "localhost"
}

func readDarwinConfiguredHostnames() (staticHostName, localHostName string) {
	info, statErr := os.Stat(darwinSystemPreferencesPlist)
	now := time.Now()

	darwinHostCache.mu.Lock()
	if darwinHostCache.valid {
		if statErr == nil && darwinHostCache.hasStat &&
			info.ModTime().Equal(darwinHostCache.modTime) &&
			info.Size() == darwinHostCache.size {
			s, l := darwinHostCache.staticHostName, darwinHostCache.localHostName
			darwinHostCache.mu.Unlock()
			return s, l
		}
		if statErr != nil && !darwinHostCache.hasStat && now.Sub(darwinHostCache.fallbackAt) < 30*time.Second {
			s, l := darwinHostCache.staticHostName, darwinHostCache.localHostName
			darwinHostCache.mu.Unlock()
			return s, l
		}
	}
	darwinHostCache.mu.Unlock()

	var s, l string
	var parsed bool
	if statErr == nil {
		if data, err := os.ReadFile(darwinSystemPreferencesPlist); err == nil {
			if ps, pl, parseErr := parseDarwinPreferencesPlist(data); parseErr == nil {
				s, l, parsed = ps, pl, true
			}
		}
	}
	if !parsed {
		s = readScutilPreference("HostName")
		l = readScutilPreference("LocalHostName")
	}

	darwinHostCache.mu.Lock()
	darwinHostCache.valid = true
	darwinHostCache.staticHostName = s
	darwinHostCache.localHostName = l
	if statErr == nil {
		darwinHostCache.hasStat = true
		darwinHostCache.modTime = info.ModTime()
		darwinHostCache.size = info.Size()
	} else {
		darwinHostCache.hasStat = false
		darwinHostCache.fallbackAt = now
	}
	darwinHostCache.mu.Unlock()

	return s, l
}

func readScutilPreference(key string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "/usr/sbin/scutil", "--get", key).Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

func parseDarwinPreferencesPlist(data []byte) (staticHostName, localHostName string, err error) {
	if bytes.HasPrefix(data, []byte("bplist")) {
		return "", "", errDarwinBinaryPlist
	}
	dec := xml.NewDecoder(bytes.NewReader(data))
	plistStart, err := nextStartElement(dec)
	if err != nil {
		return "", "", err
	}
	if plistStart.Name.Local != "plist" {
		return "", "", errors.New("expected <plist> root")
	}
	rootDict, err := nextStartElement(dec)
	if err != nil {
		return "", "", err
	}
	if rootDict.Name.Local != "dict" {
		return "", "", errors.New("expected <dict> under <plist>")
	}

	err = walkPlistDict(dec, func(key string, val xml.StartElement) error {
		if key != "System" || val.Name.Local != "dict" {
			return dec.Skip()
		}
		return walkPlistDict(dec, func(sysKey string, sysVal xml.StartElement) error {
			switch sysKey {
			case "System":
				if sysVal.Name.Local != "dict" {
					return dec.Skip()
				}
				return walkPlistDict(dec, func(k string, v xml.StartElement) error {
					if k == "HostName" && v.Name.Local == "string" {
						var s string
						if err := dec.DecodeElement(&s, &v); err != nil {
							return err
						}
						staticHostName = strings.TrimSpace(s)
						return nil
					}
					return dec.Skip()
				})
			case "Network":
				if sysVal.Name.Local != "dict" {
					return dec.Skip()
				}
				return walkPlistDict(dec, func(netKey string, netVal xml.StartElement) error {
					if netKey != "HostNames" || netVal.Name.Local != "dict" {
						return dec.Skip()
					}
					return walkPlistDict(dec, func(k string, v xml.StartElement) error {
						if k == "LocalHostName" && v.Name.Local == "string" {
							var s string
							if err := dec.DecodeElement(&s, &v); err != nil {
								return err
							}
							localHostName = strings.TrimSpace(s)
							return nil
						}
						return dec.Skip()
					})
				})
			default:
				return dec.Skip()
			}
		})
	})
	if err != nil {
		return "", "", err
	}
	return staticHostName, localHostName, nil
}

func nextStartElement(dec *xml.Decoder) (xml.StartElement, error) {
	for {
		tok, err := dec.Token()
		if err != nil {
			return xml.StartElement{}, err
		}
		if se, ok := tok.(xml.StartElement); ok {
			return se, nil
		}
	}
}

func walkPlistDict(dec *xml.Decoder, onEntry func(key string, val xml.StartElement) error) error {
	for {
		tok, err := dec.Token()
		if err != nil {
			if errors.Is(err, io.EOF) {
				return errors.New("unexpected EOF inside <dict>")
			}
			return err
		}
		switch t := tok.(type) {
		case xml.EndElement:
			if t.Name.Local == "dict" {
				return nil
			}
		case xml.StartElement:
			if t.Name.Local != "key" {
				return errors.New("expected <key> inside <dict>")
			}
			var key string
			if err := dec.DecodeElement(&key, &t); err != nil {
				return err
			}
			valStart, err := nextStartElement(dec)
			if err != nil {
				return err
			}
			if err := onEntry(key, valStart); err != nil {
				return err
			}
		}
	}
}
