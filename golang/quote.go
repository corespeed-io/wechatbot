package wechatbot

import (
	"bytes"
	"container/list"
	"crypto/md5"
	"encoding/hex"
	"encoding/json"
	"strings"
	"sync"
)

// ID is a uint64 message ID from the wire, kept as a decimal string.
//
// iLink sends message_id, msg_id and svr_id as JSON numbers up to 2^64-1, or
// as strings. An int64 field overflows above 2^63 and makes the whole message
// fail to decode; ID accepts both forms exactly.
type ID string

// UnmarshalJSON accepts a JSON number or string.
func (id *ID) UnmarshalJSON(b []byte) error {
	b = bytes.TrimSpace(b)
	if bytes.Equal(b, []byte("null")) {
		*id = ""
		return nil
	}
	if len(b) > 0 && b[0] == '"' {
		var s string
		if err := json.Unmarshal(b, &s); err != nil {
			return err
		}
		*id = ID(strings.TrimSpace(s))
		return nil
	}
	var n json.Number
	if err := json.Unmarshal(b, &n); err != nil {
		return err
	}
	*id = ID(n.String())
	return nil
}

// PartialText is ref_msg.partial_text: the user quoted only part of a message.
type PartialText struct {
	Start      string `json:"start"`
	End        string `json:"end"`
	StartIndex int    `json:"startindex"`
	EndIndex   int    `json:"endindex"`
	QuoteMD5   string `json:"quotemd5,omitempty"`
}

func nthIndex(text, value string, occurrence, from int) int {
	if value == "" || occurrence < 0 || from > len(text) {
		return -1
	}
	pos := from
	for i := 0; i <= occurrence; i++ {
		j := strings.Index(text[pos:], value)
		if j < 0 {
			return -1
		}
		pos += j
		if i < occurrence {
			pos += len(value)
		}
	}
	return pos
}

func partialCandidate(full string, p *PartialText, relative bool) (string, bool) {
	start := nthIndex(full, p.Start, p.StartIndex, 0)
	if start < 0 {
		return "", false
	}
	var end int
	if relative {
		end = nthIndex(full, p.End, p.EndIndex, start+len(p.Start))
	} else {
		end = nthIndex(full, p.End, p.EndIndex, 0)
	}
	if end < start {
		return "", false
	}
	return full[start : end+len(p.End)], true
}

// ResolvePartialQuote cuts the quoted part out of the full message text.
// endindex is seen both as a global and as a relative occurrence count;
// quotemd5, when present, picks the right one. Ported from openclaw-weixin.
func ResolvePartialQuote(full string, p *PartialText) (string, bool) {
	if full == "" || p == nil || p.Start == "" || p.End == "" {
		return "", false
	}
	var candidates []string
	for _, relative := range []bool{false, true} {
		if c, ok := partialCandidate(full, p, relative); ok && (len(candidates) == 0 || candidates[0] != c) {
			candidates = append(candidates, c)
		}
	}
	if p.QuoteMD5 == "" {
		if len(candidates) > 0 {
			return candidates[0], true
		}
		return "", false
	}
	want := strings.ToLower(p.QuoteMD5)
	for _, c := range candidates {
		sum := md5.Sum([]byte(c))
		if hex.EncodeToString(sum[:]) == want {
			return c, true
		}
	}
	return "", false
}

// cachedMessage is what the message cache keeps for one message.
type cachedMessage struct {
	id      string
	text    string
	kind    ContentType
	fromBot bool
}

// messageCache keeps recent messages by server ID so the SDK can fill in a
// quote that carries only the quoted message's ID. Oldest entries go first.
type messageCache struct {
	mu    sync.Mutex
	max   int
	order *list.List
	index map[string]*list.Element
}

func newMessageCache(max int) *messageCache {
	return &messageCache{max: max, order: list.New(), index: map[string]*list.Element{}}
}

func (c *messageCache) put(m cachedMessage) {
	if c.max <= 0 || m.id == "" {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if el, ok := c.index[m.id]; ok {
		c.order.Remove(el)
	}
	c.index[m.id] = c.order.PushBack(m)
	for c.order.Len() > c.max {
		oldest := c.order.Front()
		c.order.Remove(oldest)
		delete(c.index, oldest.Value.(cachedMessage).id)
	}
}

func (c *messageCache) get(id string) (cachedMessage, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	el, ok := c.index[id]
	if !ok {
		return cachedMessage{}, false
	}
	return el.Value.(cachedMessage), true
}

// resolve fills a quoted message's text and type from the cache.
func (c *messageCache) resolve(q *QuotedMessage) {
	if q == nil || q.MessageID == "" {
		return
	}
	hit, ok := c.get(q.MessageID)
	if !ok {
		return
	}
	fromBot := hit.fromBot
	q.FromBot = &fromBot
	if q.Type == "" {
		q.Type = hit.kind
	}
	if q.Text == "" {
		if part, ok := ResolvePartialQuote(hit.text, q.PartialText); ok {
			q.Text = part
		} else {
			q.Text = hit.text
		}
	}
}
