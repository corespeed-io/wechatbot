package wechatbot

import "testing"

func TestProtectUnderscores(t *testing.T) {
	cases := map[string]string{
		"EPS_manuscript_CN.pdf":                 "EPS＿manuscript＿CN.pdf",
		"run `my_func` then ```\na_b\n``` ok_1": "run `my_func` then ```\na_b\n``` ok＿1",
	}
	for in, want := range cases {
		if got := ProtectUnderscores(in); got != want {
			t.Errorf("ProtectUnderscores(%q) = %q, want %q", in, got, want)
		}
	}
}
