package wechatbot

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/corespeed-io/wechatbot/golang/internal/auth"
)

// Shape from issue #112: the quote carries only msg_id in an empty type-0
// item, and message_id is above 2^63.
const idOnlyQuote = `{
  "message_id": 18446744073709551615,
  "from_user_id": "u@im.wechat", "to_user_id": "b@im.bot", "client_id": "c",
  "create_time_ms": 1700000100000, "message_type": 1, "message_state": 2,
  "context_token": "ctx",
  "item_list": [{
    "type": 1, "msg_id": "v1:1",
    "ref_msg": {"message_item": {"type": 0, "msg_id": "9000000000000000000"}},
    "text_item": {"text": "quote"}
  }]
}`

func TestWireMessageDecodesUint64IDs(t *testing.T) {
	var wire WireMessage
	if err := json.Unmarshal([]byte(idOnlyQuote), &wire); err != nil {
		t.Fatalf("decode: %v", err)
	}
	msg := New().parseMessage(&wire)
	if msg.MessageID != "18446744073709551615" {
		t.Fatalf("MessageID = %q", msg.MessageID)
	}
	q := msg.QuotedMessage
	if q == nil || q.MessageID != "9000000000000000000" || q.Text != "" || q.Type != "" {
		t.Fatalf("QuotedMessage = %+v", q)
	}
}

func TestSvrIDWins(t *testing.T) {
	raw := strings.Replace(idOnlyQuote, `"ref_msg": {`, `"ref_msg": {"svr_id": 42, `, 1)
	var wire WireMessage
	if err := json.Unmarshal([]byte(raw), &wire); err != nil {
		t.Fatal(err)
	}
	if got := New().parseMessage(&wire).QuotedMessage.MessageID; got != "42" {
		t.Fatalf("got %q", got)
	}
}

func TestMessageCacheResolvesAndEvicts(t *testing.T) {
	c := newMessageCache(2)
	c.put(cachedMessage{id: "9000000000000000000", text: "original", kind: ContentText, fromBot: true})
	q := &QuotedMessage{MessageID: "9000000000000000000"}
	c.resolve(q)
	if q.Text != "original" || q.FromBot == nil || !*q.FromBot {
		t.Fatalf("resolve: %+v", q)
	}
	c.put(cachedMessage{id: "a", text: "a"})
	c.put(cachedMessage{id: "b", text: "b"})
	if _, ok := c.get("9000000000000000000"); ok {
		t.Fatal("oldest entry not evicted")
	}
}

func TestResolvePartialQuote(t *testing.T) {
	got, ok := ResolvePartialQuote("one two three two four", &PartialText{Start: "two", End: "four", StartIndex: 1})
	if !ok || got != "two four" {
		t.Fatalf("got %q %v", got, ok)
	}
}

func TestReplyReturnsMessageIDAndCachesText(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"ret":0,"message_id":18446744073709551615}`))
	}))
	defer srv.Close()
	b := New()
	b.creds = &auth.Credentials{Token: "t", BaseURL: srv.URL}
	res, err := b.ReplyWithResult(context.Background(), &IncomingMessage{UserID: "u", ContextToken: "ctx"}, SendContent{Text: "answer"})
	if err != nil || res.MessageID != "18446744073709551615" {
		t.Fatalf("got %+v %v", res, err)
	}
	if hit, ok := b.messageCache.get(res.MessageID); !ok || hit.text != "answer" {
		t.Fatalf("cache miss: %+v", hit)
	}
}
