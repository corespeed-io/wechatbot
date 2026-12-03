package protocol

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestCradleHostname(t *testing.T) {
	for in, want := range map[string]string{"10086": "g10086", "g10086": "g10086", " ": ""} {
		if got := CradleHostname(in); got != want {
			t.Errorf("CradleHostname(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestRouteTagAndVerifyPin(t *testing.T) {
	type seen struct {
		cradle, tag, auth, authType string
		body                        map[string]interface{}
	}
	var got []seen
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s := seen{
			cradle:   r.URL.Query().Get("_cradle_hostname"),
			tag:      r.Header.Get("SKRouteTag"),
			auth:     r.Header.Get("Authorization"),
			authType: r.Header.Get("AuthorizationType"),
		}
		json.NewDecoder(r.Body).Decode(&s.body)
		got = append(got, s)
		w.Write([]byte(`{"ret":0,"status":"wait","qrcode":"q","qrcode_img_content":"u"}`))
	}))
	defer srv.Close()

	c := NewClient()
	c.RouteTag = "10086"
	c.VerifyPin = true
	ctx := context.Background()
	if _, err := c.GetQRCode(ctx, srv.URL, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := c.PollQRStatus(ctx, srv.URL, "q", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := c.GetUpdates(ctx, srv.URL, "t", ""); err != nil {
		t.Fatal(err)
	}
	for i, s := range got {
		if s.cradle != "g10086" || s.tag != "10086" {
			t.Errorf("request %d: cradle=%q tag=%q", i, s.cradle, s.tag)
		}
	}
	qr := got[0]
	if qr.body["bot_spam_business_data"] != "eyJ2ZXJpZnlfcGluIjoxfQ==" {
		t.Errorf("bot_spam_business_data = %v", qr.body["bot_spam_business_data"])
	}
	if qr.auth != "" || qr.authType != "ilink_bot_token" {
		t.Errorf("QR headers: Authorization=%q AuthorizationType=%q", qr.auth, qr.authType)
	}
}
