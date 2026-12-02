package auth

import "testing"

func TestStatusNeedsVerifyCode(t *testing.T) {
	for status, want := range map[string]bool{
		"need_verifycode":               true,
		"confirmed_but_need_verifycode": true,
		"confirmed":                     false,
		"verify_code_blocked":           false,
	} {
		if got := StatusNeedsVerifyCode(status); got != want {
			t.Errorf("StatusNeedsVerifyCode(%q) = %v, want %v", status, got, want)
		}
	}
}
