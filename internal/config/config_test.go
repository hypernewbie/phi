package config

import (
	"encoding/base64"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"sync"
	"testing"

	"github.com/BurntSushi/toml"
	"github.com/hypernewbie/phi/internal/agent"
)

func TestConfigConcurrentAccess(t *testing.T) {
	tmpDir, err := os.MkdirTemp("", "phi-config-test")
	if err != nil {
		t.Fatalf("Failed to create temp dir: %v", err)
	}
	defer os.RemoveAll(tmpDir)

	// Direct tests to the temp config file path
	testConfigPath = filepath.Join(tmpDir, "config.toml")
	defer func() {
		testConfigPath = ""
	}()

	// Save initial config
	cfg := loadConfig()
	cfg.ThemeColor = "purple"
	saveConfig(cfg)

	// Stress concurrent reads and writes. Each writer iteration is a load plus
	// a full TOML save, so cost is dominated by disk writes rather than by
	// contention. Fifty goroutines racing ten writes each still exercises the
	// mutex; a hundred each only buys ~35s of blocked test time.
	var wg sync.WaitGroup
	numRoutines := 50
	operationsPerRoutine := 10

	for i := 0; i < numRoutines; i++ {
		wg.Add(2)

		// Reader routine
		go func() {
			defer wg.Done()
			for j := 0; j < operationsPerRoutine; j++ {
				_ = loadConfig()
			}
		}()

		// Writer routine
		go func(id int) {
			defer wg.Done()
			for j := 0; j < operationsPerRoutine; j++ {
				c := loadConfig()
				if id%2 == 0 {
					c.ThemeColor = "gold"
				} else {
					c.ThemeColor = "cyan"
				}
				saveConfig(c)
			}
		}(i)
	}

	wg.Wait()

	// Final verification
	finalCfg := loadConfig()
	if finalCfg.ThemeColor != "gold" && finalCfg.ThemeColor != "cyan" {
		t.Errorf("Unexpected final theme color: %s", finalCfg.ThemeColor)
	}
}

// Regression test for the 2026-07-14 poisoning incident: a test that
// forgot isolation silently wrote three fake workspaces into the
// user's live ~/.phi/config.toml. The store's path guard now panics
// when a test resolves a path without an explicit primary. This test
// pins the panic behavior so the guard is never accidentally weakened.
func TestConfigFilePathPanicsUnderTestWithoutOverride(t *testing.T) {
	// Save and clear the test path for the duration of this sub-test.
	saved := testConfigPath
	testConfigPath = ""
	defer func() { testConfigPath = saved }()

	defer func() {
		if r := recover(); r != nil {
			msg, ok := r.(string)
			if !ok {
				t.Fatalf("PrimaryPath() panicked with non-string: %v", r)
			}
			if !strings.Contains(msg, "temp file") {
				t.Fatalf("panic message should name the temp-file requirement, got: %s", msg)
			}
			// OK — guard fired as expected.
			return
		}
		t.Fatal("PrimaryPath() did not panic under test without an explicit path; " +
			"the live-config guard has been silently weakened.")
	}()

	_ = currentStore().PrimaryPath()
}

// Regression test for the sanitize-on-save defense: even if a test
// somehow reaches saveConfig with test paths in the workspace list,
// those paths never reach disk. Pin the rule so a future refactor
// can't accidentally let them through.
func TestSaveConfigNeverPersistsTestScratchPaths(t *testing.T) {
	withTempConfig(t)

	// Reload to get the defaults, then poison the list with test
	// artifacts and call saveConfig. After save, reload and verify
	// none of the poison survived.
	cfg := loadConfig()
	poisoned := []string{
		`C:/Users/tester/AppData/Local/Temp/phi-test-alpha`,
		`C:/Users/tester/AppData/Local/Temp/phi-test-beta`,
		`C:/Users/tester/AppData/Local/Temp/phi-test-gamma`,
		`/tmp/phi-test-delta`,
		`/var/folders/ab/T/phi-test-eps/working`,
		`C:/code/github/phi`, // legitimate, must survive
	}
	cfg.Workspaces = poisoned
	cfg.WorkspaceRoots = poisoned
	saveConfig(cfg)

	reloaded := loadConfig()
	for _, bad := range poisoned[:len(poisoned)-1] {
		for _, ws := range reloaded.Workspaces {
			if ws == bad {
				t.Errorf("test scratch path persisted to disk: %s", bad)
			}
		}
		for _, root := range reloaded.WorkspaceRoots {
			if root == bad {
				t.Errorf("test scratch root persisted to disk: %s", bad)
			}
		}
	}
	// The legitimate path must survive the filter.
	found := false
	for _, ws := range reloaded.Workspaces {
		if ws == `C:/code/github/phi` {
			found = true
			break
		}
	}
	if !found {
		t.Error("legitimate workspace path was filtered out by the test-artifact guard")
	}
	found = false
	for _, root := range reloaded.WorkspaceRoots {
		if root == `C:/code/github/phi` {
			found = true
			break
		}
	}
	if !found {
		t.Error("legitimate workspace root was filtered out by the test-artifact guard")
	}
}

// Unit test for the artifact detector heuristic. The rule: the
// basename must start with `phi-test-` or `phi-shims-`. Real user
// workspaces never do, so the false-positive rate is zero.
func TestLooksLikeTestArtifact(t *testing.T) {
	cases := []struct {
		path string
		want bool
	}{
		// Legitimate user workspaces — always false.
		{`C:/code/github/phi`, false},
		{`C:\code\ae`, false},
		{`/home/user/projects/myapp`, false},
		{`H:\ASSET\astra_reality\lore_obsidian_vault`, false},
		{`/tmp/real-project`, false}, // /tmp/ but no phi-test prefix
		{``, false},

		// Test scratch paths created by MkdirTemp / CreateTemp.
		{`C:/Users/HyperNewbie/AppData/Local/Temp/phi-test-alpha`, true},
		{`/tmp/phi-test-alpha`, true},
		{`/var/folders/ab/T/phi-test-xyz/working`, true},
		{`/tmp/phi-shims-1234/clipboard`, true},
	}
	for _, c := range cases {
		got := looksLikeTestArtifact(c.path)
		if got != c.want {
			t.Errorf("looksLikeTestArtifact(%q): got %v, want %v", c.path, got, c.want)
		}
	}
}

// Sanity: confirm withTempConfig sets testConfigPath to a real file.
// (The restore-on-cleanup behavior is provided by t.Cleanup itself and
// doesn't need a separate pin test.)
func TestWithTempConfigSets(t *testing.T) {
	savedBefore := testConfigPath
	defer func() { testConfigPath = savedBefore }()

	path := withTempConfig(t)
	if path == "" {
		t.Fatal("withTempConfig returned empty path")
	}
	if testConfigPath != path {
		t.Errorf("withTempConfig did not set testConfigPath; got %q want %q", testConfigPath, path)
	}
	if _, err := os.Stat(path); err != nil {
		t.Errorf("withTempConfig path not created: %v", err)
	}
}

// Ensure that even tests pinning testConfigPath via the raw variable
// (not the helper) can round-trip a config write without touching the
// live file. This is the documented escape hatch for the guard panic.
func TestTestConfigPathOverrideBypassesGuard(t *testing.T) {
	dir := t.TempDir()
	saved := testConfigPath
	testConfigPath = filepath.Join(dir, "config.toml")
	t.Cleanup(func() { testConfigPath = saved })

	cfg := loadConfig()
	cfg.ThemeColor = "gold"
	saveConfig(cfg)

	b, err := os.ReadFile(testConfigPath)
	if err != nil {
		t.Fatalf("readback: %v", err)
	}
	var got Config
	if err := toml.Unmarshal(b, &got); err != nil {
		t.Fatalf("parse back: %v", err)
	}
	if got.ThemeColor != "gold" {
		t.Errorf("override did not persist: got %s, want gold", got.ThemeColor)
	}
}

func TestCompressionEnabledDefaultsTrue(t *testing.T) {
	withTempConfig(t)
	if !loadConfig().CompressionEnabled {
		t.Fatal("CompressionEnabled must default to true with an empty config")
	}
}

func TestCompressionEnabledExplicitFalse(t *testing.T) {
	cfgPath := withTempConfig(t)
	if err := os.WriteFile(cfgPath, []byte("compression_enabled = false\n"), 0o644); err != nil {
		t.Fatalf("write config: %v", err)
	}
	if loadConfig().CompressionEnabled {
		t.Fatal("explicit false must win over the seeded default")
	}
}

func TestConfigTOMLRoundTrip(t *testing.T) {
	path := withTempConfig(t)
	cfg := Config{Workspaces: []string{"/tmp/work"}, ThemeColor: "amber", ExpandedWorktrees: map[string]bool{"/tmp/work": true}, ActiveWorktrees: map[string]string{"/tmp/work": "branch"}, ModelPresets: ModelPresetsMap{"pi": {"model-a"}}, ThinkingPresets: []string{"low"}, QuickCommands: []QuickCommand{{Name: "status", Command: "git status"}}, Peers: []PeerConfig{{Name: "peer", URL: "http://localhost"}}, UIFontSize: 0, SessionListPageSize: 0}
	if err := writeConfigLocked(cfg); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var got Config
	if err := toml.Unmarshal(data, &got); err != nil {
		t.Fatal(err)
	}
	if got.ThemeColor != cfg.ThemeColor || !reflect.DeepEqual(got.ExpandedWorktrees, cfg.ExpandedWorktrees) || !reflect.DeepEqual(got.QuickCommands, cfg.QuickCommands) || !reflect.DeepEqual(got.Peers, cfg.Peers) {
		t.Fatalf("round trip mismatch: %#v", got)
	}
}

func TestConfigChangeDetectionNoOp(t *testing.T) {
	path := withTempConfig(t)
	cfg := applyDefaults(Config{CompressionEnabled: true})
	if err := writeConfigLocked(cfg); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, append(before, []byte("\n# sentinel\n")...), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg.ThemeColor = "purple"
	if err := writeConfigLocked(cfg); err != nil {
		t.Fatal(err)
	}
	after, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(after, append(before, []byte("\n# sentinel\n")...)) {
		t.Fatal("no-op write changed TOML bytes")
	}
}

func TestConfigCompressionDefaultsBeforeDecode(t *testing.T) {
	path := withTempConfig(t)
	if err := os.WriteFile(path, []byte("theme_color = 'amber'\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if !loadConfig().CompressionEnabled {
		t.Fatal("missing key must default true")
	}
	if err := os.WriteFile(path, []byte("compression_enabled = false\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if loadConfig().CompressionEnabled {
		t.Fatal("explicit false must remain false")
	}
}

func TestConfigLegacyFallbackIsReadOnly(t *testing.T) {
	primary := withTempConfig(t)
	legacy := withTempLegacyConfig(t)
	if err := os.Remove(primary); err != nil {
		t.Fatal(err)
	}
	legacyBytes := []byte(`{"theme_color":"amber","model_presets":["legacy-model"]}`)
	if err := os.WriteFile(legacy, legacyBytes, 0o640); err != nil {
		t.Fatal(err)
	}
	cfg, err := readConfigLocked()
	if err != nil || cfg.ThemeColor != "amber" || !reflect.DeepEqual(cfg.ModelPresets["pi"], []string{"legacy-model"}) {
		t.Fatalf("legacy fallback: cfg=%+v err=%v", cfg, err)
	}
	if _, err := os.Lstat(primary); !os.IsNotExist(err) {
		t.Fatalf("read-only fallback created TOML: %v", err)
	}
	after, err := os.ReadFile(legacy)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(after, legacyBytes) {
		t.Fatal("fallback read modified legacy JSON")
	}
	if got := loadConfig(); got.ThemeColor != "amber" {
		t.Fatalf("fallback theme = %q", got.ThemeColor)
	}
}

func TestConfigFilteringRemovesPoisonAlreadyOnDisk(t *testing.T) {
	path := withTempConfig(t)
	if err := os.WriteFile(path, []byte("workspaces = [\"/tmp/phi-test-poison\"]\ntheme_color = \"purple\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg := loadConfig()
	saveConfig(cfg)
	if strings.Contains(string(mustRead(t, path)), "phi-test-poison") {
		t.Fatal("poisoned workspace survived filtered save")
	}
}

func TestConfigTOMLFileAndNewDirectoryPermissions(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("mode bits are not meaningful on Windows")
	}
	path := filepath.Join(t.TempDir(), "private", "config.toml")
	original := testConfigPath
	testConfigPath = path
	t.Cleanup(func() { testConfigPath = original })
	if err := writeConfigLocked(Config{ThemeColor: "purple", CompressionEnabled: true}); err != nil {
		t.Fatal(err)
	}
	fileInfo, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	dirInfo, err := os.Stat(filepath.Dir(path))
	if err != nil {
		t.Fatal(err)
	}
	if fileInfo.Mode().Perm() != 0o600 || dirInfo.Mode().Perm() != 0o700 {
		t.Fatalf("permissions file=%o dir=%o", fileInfo.Mode().Perm(), dirInfo.Mode().Perm())
	}
	if err := os.Chmod(filepath.Dir(path), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := writeConfigLocked(Config{ThemeColor: "amber", CompressionEnabled: true}); err != nil {
		t.Fatal(err)
	}
	dirInfo, err = os.Stat(filepath.Dir(path))
	if err != nil {
		t.Fatal(err)
	}
	if dirInfo.Mode().Perm() != 0o750 {
		t.Fatalf("existing directory mode loosened to %o", dirInfo.Mode().Perm())
	}
}

func TestConfigTOMLPrecedenceAndNoFallbackWhenPresent(t *testing.T) {
	primary := withTempConfig(t)
	legacy := withTempLegacyConfig(t)
	if err := os.WriteFile(legacy, []byte(`{"theme_color":"legacy"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, content := range []string{"", "  \n  ", "# comment only\n"} {
		if err := os.WriteFile(primary, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
		cfg, err := readConfigLocked()
		if err != nil || cfg.ThemeColor != "" {
			t.Fatalf("primary %q: cfg=%+v err=%v", content, cfg, err)
		}
	}
	if err := os.WriteFile(primary, []byte("broken = [\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := readConfigLocked(); err == nil {
		t.Fatal("malformed primary unexpectedly used legacy fallback")
	}
}

func TestConfigNoOpSavePreservesCommentAndChangedValueRewrites(t *testing.T) {
	path := withTempConfig(t)
	cfg := applyDefaults(Config{CompressionEnabled: true, ThemeColor: "purple", ThinkingPresets: []string{"low"}})
	if err := writeConfigLocked(cfg); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, append(mustRead(t, path), []byte("# preserved\n")...), 0o600); err != nil {
		t.Fatal(err)
	}
	saveConfig(cfg)
	// The handler path this used to drive is now an HTTP-level test; the
	// store update below is the same no-op write the handler performs.
	if _, err := currentStore().Update(func(cfg *Config) error {
		cfg.ThinkingPresets = []string{"low"}
		return nil
	}); err != nil {
		t.Fatalf("thinking presets update: %v", err)
	}
	if !strings.Contains(string(mustRead(t, path)), "# preserved") {
		t.Fatal("no-op writer removed comment")
	}
	cfg.ThemeColor = "amber"
	saveConfig(cfg)
	if strings.Contains(string(mustRead(t, path)), "# preserved") || loadConfig().ThemeColor != "amber" {
		t.Fatal("changed value did not rewrite and reload")
	}
}

func mustRead(t *testing.T, path string) []byte {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestConfigTOMLBOMAndCRLF(t *testing.T) {
	path := withTempConfig(t)
	for _, content := range [][]byte{[]byte("theme_color = 'amber'\r\n"), append([]byte{0xef, 0xbb, 0xbf}, []byte("theme_color = 'amber'\n")...)} {
		if err := os.WriteFile(path, content, 0o600); err != nil {
			t.Fatal(err)
		}
		var cfg Config
		if err := toml.Unmarshal(content, &cfg); err != nil {
			t.Fatalf("pinned TOML decoder rejected input %q: %v", content, err)
		}
	}
}

func TestConfigTOMLUsesAbsoluteMapKeys(t *testing.T) {
	path := withTempConfig(t)
	cfg := Config{ExpandedWorktrees: map[string]bool{filepath.Join(string(os.PathSeparator), "tmp", "repo"): true}, CompressionEnabled: true}
	if err := writeConfigLocked(cfg); err != nil {
		t.Fatal(err)
	}
	var got Config
	b, _ := os.ReadFile(path)
	if err := toml.Unmarshal(b, &got); err != nil {
		t.Fatal(err)
	}
	if len(got.ExpandedWorktrees) != 1 {
		t.Fatalf("map key lost: %v", got.ExpandedWorktrees)
	}
}

func TestConfigStartupLoadRejectsInvalidOrUnreadableConfig(t *testing.T) {
	for _, tc := range []struct {
		name, content string
	}{
		{"invalid type after verifier", "access_password_hash = \"" + testAccessHash() + "\"\nui_font_size = 'not-an-integer'\n"},
		{"invalid type before verifier", "ui_font_size = 'not-an-integer'\naccess_password_hash = \"" + testAccessHash() + "\"\n"},
		{"malformed TOML", "theme_color = [\n"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			primary := withTempConfig(t)
			legacy := withTempLegacyConfig(t)
			if err := os.WriteFile(primary, []byte(tc.content), 0o600); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(legacy, []byte(`{"theme_color":"stale-legacy"}`), 0o600); err != nil {
				t.Fatal(err)
			}
			if _, err := loadConfigWithError(); err == nil {
				t.Fatal("startup accepted an invalid config and can disable access protection")
			}
			if got := mustRead(t, primary); string(got) != tc.content {
				t.Fatal("startup load modified the invalid primary")
			}
		})
	}
	t.Run("unreadable primary", func(t *testing.T) {
		primary := withTempConfig(t)
		if err := os.Remove(primary); err != nil {
			t.Fatal(err)
		}
		if err := os.Mkdir(primary, 0o700); err != nil {
			t.Fatal(err)
		}
		if _, err := loadConfigWithError(); err == nil {
			t.Fatal("startup accepted a directory as config")
		}
	})
}

func TestConfigStartupLoadDefaultsAndLegacyFallback(t *testing.T) {
	primary := withTempConfig(t)
	legacy := withTempLegacyConfig(t)
	if err := os.Remove(primary); err != nil {
		t.Fatal(err)
	}
	cfg, err := loadConfigWithError()
	if err != nil || cfg.ThemeColor != "purple" || !cfg.CompressionEnabled {
		t.Fatalf("fresh config defaults: cfg=%+v err=%v", cfg, err)
	}
	if err := os.WriteFile(legacy, []byte(`{"access_password_hash":"`+testAccessHash()+`","compression_enabled":false}`), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err = loadConfigWithError()
	if err != nil || cfg.AccessPasswordHash != testAccessHash() || cfg.CompressionEnabled {
		t.Fatalf("valid legacy startup config: cfg=%+v err=%v", cfg, err)
	}
	if err := os.WriteFile(legacy, []byte(`{"access_password_hash":`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := loadConfigWithError(); err == nil {
		t.Fatal("startup accepted malformed legacy JSON")
	}
	if err := os.WriteFile(primary, []byte("# deliberately empty primary\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err = loadConfigWithError()
	if err != nil || cfg.ThemeColor != "purple" || cfg.AccessPasswordHash != "" {
		t.Fatalf("blank primary must win over malformed legacy: cfg=%+v err=%v", cfg, err)
	}
}

func TestConfigMalformedPrimaryIsNotOverwrittenBySave(t *testing.T) {
	path := withTempConfig(t)
	before := []byte("theme_color = [\n")
	if err := os.WriteFile(path, before, 0o600); err != nil {
		t.Fatal(err)
	}
	cfg := Config{ThemeColor: "amber", CompressionEnabled: true}
	if err := writeConfigLocked(cfg); err == nil {
		t.Fatal("writeConfigLocked accepted malformed primary TOML")
	}
	saveConfig(cfg)
	if got := mustRead(t, path); !reflect.DeepEqual(got, before) {
		t.Fatalf("malformed primary changed: got %q want %q", got, before)
	}
}

func TestConfigInvalidMigrationMarkerCannotBeOverwritten(t *testing.T) {
	path := withTempConfig(t)
	id := base64.RawURLEncoding.EncodeToString(make([]byte, 16))
	before := []byte("[access_auth_migration]\nstate = \"complete\"\nid = \"" + id + "\"\nextra = true\n")
	if err := os.WriteFile(path, before, 0o600); err != nil {
		t.Fatal(err)
	}
	cfg := Config{ThemeColor: "amber", CompressionEnabled: true}
	if err := writeConfigLocked(cfg); err == nil {
		t.Fatal("writer accepted unknown reserved auth metadata")
	}
	saveConfig(cfg)
	if got := mustRead(t, path); !reflect.DeepEqual(got, before) {
		t.Fatalf("invalid marker changed: got %q want %q", got, before)
	}
}

func TestConfigMalformedLegacyRemainsReadOnly(t *testing.T) {
	primary := withTempConfig(t)
	legacy := withTempLegacyConfig(t)
	if err := os.Remove(primary); err != nil {
		t.Fatal(err)
	}
	legacyBytes := []byte(`{"theme_color":`)
	if err := os.WriteFile(legacy, legacyBytes, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := readConfigLocked(); err == nil {
		t.Fatal("malformed legacy JSON was accepted")
	}
	if _, err := os.Lstat(primary); !os.IsNotExist(err) {
		t.Fatalf("fallback read created TOML: stat error=%v", err)
	}
	if got := mustRead(t, legacy); !reflect.DeepEqual(got, legacyBytes) {
		t.Fatalf("legacy JSON changed: got %q want %q", got, legacyBytes)
	}
}

func TestConfigDanglingPrimarySymlinkBlocksLegacyFallback(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("symlink creation may require elevated privileges on Windows")
	}
	primary := withTempConfig(t)
	legacy := withTempLegacyConfig(t)
	if err := os.Remove(primary); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(filepath.Dir(primary), "missing-config.toml"), primary); err != nil {
		t.Fatalf("create dangling primary symlink: %v", err)
	}
	legacyBytes := []byte(`{"theme_color":"stale-legacy"}`)
	if err := os.WriteFile(legacy, legacyBytes, 0o600); err != nil {
		t.Fatal(err)
	}
	if cfg, err := readConfigLocked(); err == nil || cfg.ThemeColor == "stale-legacy" {
		t.Fatalf("dangling primary used legacy fallback: cfg=%+v err=%v", cfg, err)
	}
	info, err := os.Lstat(primary)
	if err != nil {
		t.Fatalf("read-only fallback removed dangling symlink: %v", err)
	}
	if info.Mode()&os.ModeSymlink == 0 {
		t.Fatal("read-only fallback replaced dangling primary symlink")
	}
	if got := mustRead(t, legacy); !reflect.DeepEqual(got, legacyBytes) {
		t.Fatalf("legacy JSON changed: got %q want %q", got, legacyBytes)
	}
}

// TestModelPresetDefaultsMerge pins that legacy list presets migrate under
// "pi" and fixed coders keep their defaults. The pre-split main-package test
// asserted this through the same helper.
func TestModelPresetDefaultsMerge(t *testing.T) {
	merged := ensureModelPresetDefaults(ModelPresetsMap{"pi": {"test-model-1", "test-model-2"}})
	if !reflect.DeepEqual(merged["pi"], []string{"test-model-1", "test-model-2"}) {
		t.Errorf("pi presets changed: %v", merged["pi"])
	}
	if !reflect.DeepEqual(merged["opencode"], []string{"opencode/big-pickle"}) {
		t.Errorf("opencode defaults = %v", merged["opencode"])
	}
	if !reflect.DeepEqual(merged["claude"], []string{"fable", "opus", "sonnet", "haiku"}) {
		t.Errorf("claude defaults = %v", merged["claude"])
	}
	if !reflect.DeepEqual(merged["agy"], agent.Slugs()) {
		t.Errorf("agy defaults = %v, want %v", merged["agy"], agent.Slugs())
	}
	// An explicit empty list is a user choice for open-identifier coders —
	// but not for agy, whose options are the closed catalog (empty would
	// guarantee whitelist rejections on every blind entry).
	if got := ensureModelPresetDefaults(ModelPresetsMap{"claude": {}}); len(got["claude"]) != 0 {
		t.Errorf("explicit empty claude list must stay empty, got %v", got["claude"])
	}
	if got := ensureModelPresetDefaults(ModelPresetsMap{"agy": {}}); !reflect.DeepEqual(got["agy"], agent.Slugs()) {
		t.Errorf("explicit empty agy list must complete to the catalog, got %v", got["agy"])
	}

	// Legacy 4-element agy presets slice is ignored in favor of the fixed catalog.
	legacyAgy := ModelPresetsMap{"agy": {"gemini-3.5-flash", "gemini-3.1-pro", "gemini-1.5-pro", "gemini-1.5-flash"}}
	upgraded := ensureModelPresetDefaults(legacyAgy)
	if !reflect.DeepEqual(upgraded["agy"], agent.Slugs()) {
		t.Errorf("legacy agy defaults upgrade = %v, want %v", upgraded["agy"], agent.Slugs())
	}

	// Any stored or custom agy entries (retired slugs, custom names, etc.) are
	// completely ignored — agy is never customizable and always serves the real catalog.
	customAgy := ModelPresetsMap{"agy": {"custom-gemini-preview", "gemini-4-argon-high", "gpt-oss-120b-medium"}}
	locked := ensureModelPresetDefaults(customAgy)
	if !reflect.DeepEqual(locked["agy"], agent.Slugs()) {
		t.Errorf("agy presets must ignore stored entries: got %v, want %v", locked["agy"], agent.Slugs())
	}
}
