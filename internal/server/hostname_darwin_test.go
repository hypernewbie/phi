//go:build darwin

package server

import (
	"errors"
	"os"
	"testing"
)

func TestResolveDarwinHostname(t *testing.T) {
	cases := []struct {
		name           string
		staticHostName string
		localHostName  string
		kernelHostname string
		want           string
	}{
		{
			name:           "prefers LocalHostName over DHCP reverse-DNS PTR kernel hostname",
			staticHostName: "",
			localHostName:  "Callisto",
			kernelHostname: "unknownb6eb006946b0.attlocal.net",
			want:           "Callisto.local",
		},
		{
			name:           "preserves explicit static HostName over LocalHostName",
			staticHostName: "callisto.corp.example",
			localHostName:  "Callisto",
			kernelHostname: "unknownb6eb006946b0.attlocal.net",
			want:           "callisto.corp.example",
		},
		{
			name:           "does not double-append .local suffix",
			staticHostName: "",
			localHostName:  "Callisto.local",
			kernelHostname: "unknownb6eb006946b0.attlocal.net",
			want:           "Callisto.local",
		},
		{
			name:           "falls back to kernel hostname when SystemConfiguration has neither",
			staticHostName: "",
			localHostName:  "",
			kernelHostname: "fallback-mac.local",
			want:           "fallback-mac.local",
		},
		{
			name:           "falls back to localhost when everything is empty",
			staticHostName: "  ",
			localHostName:  "",
			kernelHostname: "",
			want:           "localhost",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := resolveDarwinHostname(tc.staticHostName, tc.localHostName, tc.kernelHostname)
			if got != tc.want {
				t.Errorf("resolveDarwinHostname(%q, %q, %q) = %q, want %q",
					tc.staticHostName, tc.localHostName, tc.kernelHostname, got, tc.want)
			}
		})
	}
}

func TestParseDarwinPreferencesPlist(t *testing.T) {
	t.Run("LocalHostName only (macOS default)", func(t *testing.T) {
		raw := []byte(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CurrentSet</key>
	<string>/Sets/1234</string>
	<key>NetworkServices</key>
	<dict>
		<key>svc1</key>
		<dict>
			<key>Proxies</key>
			<dict>
				<key>ExceptionsList</key>
				<array>
					<string>*.local</string>
				</array>
			</dict>
		</dict>
	</dict>
	<key>System</key>
	<dict>
		<key>Network</key>
		<dict>
			<key>HostNames</key>
			<dict>
				<key>LocalHostName</key>
				<string>Callisto</string>
			</dict>
		</dict>
		<key>System</key>
		<dict>
			<key>ComputerName</key>
			<string>Callisto</string>
			<key>ComputerNameEncoding</key>
			<integer>0</integer>
		</dict>
	</dict>
</dict>
</plist>`)
		staticHost, localHost, err := parseDarwinPreferencesPlist(raw)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if staticHost != "" || localHost != "Callisto" {
			t.Errorf("got (%q, %q), want (%q, %q)", staticHost, localHost, "", "Callisto")
		}
	})

	t.Run("static HostName and LocalHostName both set", func(t *testing.T) {
		raw := []byte(`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
	<key>System</key>
	<dict>
		<key>System</key>
		<dict>
			<key>HostName</key>
			<string>studio.example.com</string>
			<key>ComputerName</key>
			<string>Mac Studio</string>
		</dict>
		<key>Network</key>
		<dict>
			<key>HostNames</key>
			<dict>
				<key>LocalHostName</key>
				<string>Mac-Studio</string>
			</dict>
		</dict>
	</dict>
</dict>
</plist>`)
		staticHost, localHost, err := parseDarwinPreferencesPlist(raw)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if staticHost != "studio.example.com" || localHost != "Mac-Studio" {
			t.Errorf("got (%q, %q), want (%q, %q)", staticHost, localHost, "studio.example.com", "Mac-Studio")
		}
	})

	t.Run("binary plist returns errDarwinBinaryPlist for scutil fallback", func(t *testing.T) {
		_, _, err := parseDarwinPreferencesPlist([]byte("bplist00\x00\x01"))
		if !errors.Is(err, errDarwinBinaryPlist) {
			t.Fatalf("got err=%v, want errDarwinBinaryPlist", err)
		}
	})

	t.Run("malformed XML returns error", func(t *testing.T) {
		if _, _, err := parseDarwinPreferencesPlist([]byte("<plist><dict><key>System</key>")); err == nil {
			t.Fatal("expected error for truncated XML plist")
		}
	})
}

func TestReadDarwinPreferencesPlistLive(t *testing.T) {
	data, err := os.ReadFile(darwinSystemPreferencesPlist)
	if err != nil {
		t.Skipf("cannot read %s: %v", darwinSystemPreferencesPlist, err)
	}
	staticHost, localHost, err := parseDarwinPreferencesPlist(data)
	if errors.Is(err, errDarwinBinaryPlist) {
		t.Skip("host preferences.plist is binary")
	}
	if err != nil {
		t.Fatalf("failed to parse live preferences.plist: %v", err)
	}
	got := resolveDarwinHostname(staticHost, localHost, "")
	if got == "" {
		t.Fatal("expected non-empty resolved hostname from live preferences.plist")
	}
	if staticHost == "" && localHost != "" && got != localHost+".local" {
		t.Errorf("got %q, want %q", got, localHost+".local")
	}
}
