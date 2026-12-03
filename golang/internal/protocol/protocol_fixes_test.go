package protocol

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
)

func TestChannelVersionStartsWithUpstreamVersion(t *testing.T) {
	want := UpstreamProtocolVersion + "/wechatbot-go-" + SDKVersion
	if ChannelVersion != want {
		t.Fatalf("ChannelVersion = %q, want %q", ChannelVersion, want)
	}
	if DefaultBotAgent != "WeChatBot/"+SDKVersion {
		t.Fatalf("DefaultBotAgent = %q", DefaultBotAgent)
	}
	parts := strings.Split(UpstreamProtocolVersion, ".")
	var n [3]int
	for i, p := range parts {
		n[i], _ = strconv.Atoi(p)
	}
	if got, want := CommonHeaders().Get("iLink-App-ClientVersion"), strconv.Itoa(n[0]<<16|n[1]<<8|n[2]); got != want {
		t.Fatalf("iLink-App-ClientVersion = %q, want %q", got, want)
	}
}

func TestPollQRStatusTreatsFailureAsWait(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hj, _ := w.(http.Hijacker)
		conn, _, _ := hj.Hijack()
		conn.Close() // drop the connection: a network error
	}))
	defer srv.Close()
	st, err := NewClient().PollQRStatus(context.Background(), srv.URL, "qr", "")
	if err != nil || st.Status != "wait" {
		t.Fatalf("got (%+v, %v), want status wait", st, err)
	}
}

func TestSendMessageRetMinus2HasHint(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(map[string]interface{}{"ret": -2, "errmsg": "invalid arguments"})
	}))
	defer srv.Close()
	err := NewClient().SendMessage(context.Background(), srv.URL, "t", map[string]string{})
	var apiErr *APIError
	if !errors.As(err, &apiErr) || !apiErr.IsSendRejected() || !strings.Contains(apiErr.Message, "24 hours") {
		t.Fatalf("got %v", err)
	}
}
