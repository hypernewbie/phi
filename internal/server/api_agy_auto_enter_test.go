package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/hypernewbie/phi/internal/config"
)

func TestAgyAutoEnterSetting(t *testing.T) {
	t.Run("enabled at 3s by default when omitted", func(t *testing.T) {
		withTempConfig(t)
		cfg := testServer.loadConfig()
		if !cfg.AgyAutoEnterEnabled() {
			t.Fatal("AgyAutoEnterEnabled should default to true")
		}
		if got := config.ResolvedAgyAutoEnterSeconds(cfg.AgyAutoEnterSeconds); got != 3 {
			t.Fatalf("expected default interval 3s, got %d", got)
		}
	})

	t.Run("persists explicit enabled and interval across save/load", func(t *testing.T) {
		withTempConfig(t)
		cfg := testServer.loadConfig()
		disabled := false
		cfg.AgyAutoEnter = &disabled
		cfg.AgyAutoEnterSeconds = 9
		testServer.saveConfig(cfg)

		reloaded := testServer.loadConfig()
		if reloaded.AgyAutoEnterEnabled() {
			t.Fatal("expected AgyAutoEnterEnabled to be false after reload")
		}
		if reloaded.AgyAutoEnterSeconds != 9 {
			t.Fatalf("expected AgyAutoEnterSeconds=9, got %d", reloaded.AgyAutoEnterSeconds)
		}
	})

	t.Run("updates enabled and seconds independently and clamps bounds", func(t *testing.T) {
		withTempConfig(t)

		// Set custom seconds while leaving enabled at default true
		reqSec := httptest.NewRequest(http.MethodPost, "/api/config/agy-auto-enter", bytes.NewBufferString(`{"seconds": 5}`))
		wSec := httptest.NewRecorder()
		testServer.handleAgyAutoEnter(wSec, reqSec)
		if wSec.Code != http.StatusOK {
			t.Fatalf("expected 200 OK, got %d", wSec.Code)
		}
		cfg := testServer.loadConfig()
		if !cfg.AgyAutoEnterEnabled() || cfg.AgyAutoEnterSeconds != 5 {
			t.Fatalf("unexpected state after seconds update: enabled=%v seconds=%d", cfg.AgyAutoEnterEnabled(), cfg.AgyAutoEnterSeconds)
		}

		// Toggle off without losing custom seconds
		reqOff := httptest.NewRequest(http.MethodPost, "/api/config/agy-auto-enter", bytes.NewBufferString(`{"enabled": false}`))
		wOff := httptest.NewRecorder()
		testServer.handleAgyAutoEnter(wOff, reqOff)
		if wOff.Code != http.StatusOK {
			t.Fatalf("expected 200 OK, got %d", wOff.Code)
		}
		cfg = testServer.loadConfig()
		if cfg.AgyAutoEnterEnabled() || cfg.AgyAutoEnterSeconds != 5 {
			t.Fatalf("unexpected state after disable: enabled=%v seconds=%d", cfg.AgyAutoEnterEnabled(), cfg.AgyAutoEnterSeconds)
		}

		// Clamp low and high bounds
		for _, tc := range []struct {
			in   string
			want int
		}{
			{`{"seconds": 0}`, 1},
			{`{"seconds": -4}`, 1},
			{`{"seconds": 999}`, 60},
		} {
			req := httptest.NewRequest(http.MethodPost, "/api/config/agy-auto-enter", bytes.NewBufferString(tc.in))
			w := httptest.NewRecorder()
			testServer.handleAgyAutoEnter(w, req)
			if w.Code != http.StatusOK {
				t.Fatalf("input %s: expected 200 OK, got %d", tc.in, w.Code)
			}
			if got := testServer.loadConfig().AgyAutoEnterSeconds; got != tc.want {
				t.Fatalf("input %s: got %d, want %d", tc.in, got, tc.want)
			}
		}
	})

	t.Run("rejects non-POST and malformed JSON", func(t *testing.T) {
		wGet := httptest.NewRecorder()
		testServer.handleAgyAutoEnter(wGet, httptest.NewRequest(http.MethodGet, "/api/config/agy-auto-enter", nil))
		if wGet.Code != http.StatusMethodNotAllowed {
			t.Fatalf("expected 405, got %d", wGet.Code)
		}

		wBad := httptest.NewRecorder()
		testServer.handleAgyAutoEnter(wBad, httptest.NewRequest(http.MethodPost, "/api/config/agy-auto-enter", bytes.NewBufferString(`{`)))
		if wBad.Code != http.StatusBadRequest {
			t.Fatalf("expected 400, got %d", wBad.Code)
		}
	})

	t.Run("appears in GET /api/config payload", func(t *testing.T) {
		withTempConfig(t)

		req := httptest.NewRequest(http.MethodGet, "/api/config", nil)
		w := httptest.NewRecorder()
		testServer.handleConfig(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("expected 200 OK, got %d", w.Code)
		}

		var resp map[string]any
		if err := json.NewDecoder(w.Body).Decode(&resp); err != nil {
			t.Fatalf("failed to decode /api/config response: %v", err)
		}
		if resp["agy_auto_enter"] != true {
			t.Fatalf("expected default agy_auto_enter=true, got %v", resp["agy_auto_enter"])
		}
		if resp["agy_auto_enter_seconds"] != float64(3) {
			t.Fatalf("expected default agy_auto_enter_seconds=3, got %v", resp["agy_auto_enter_seconds"])
		}
	})
}
