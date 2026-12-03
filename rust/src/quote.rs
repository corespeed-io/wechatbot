//! Exact uint64 message IDs, partial quotes, and the in-memory message cache
//! that fills ID-only quotes.

use md5::{Digest, Md5};
use serde::{Deserialize, Deserializer, Serialize};
use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;

use crate::types::{ContentType, QuotedMessage};

/// Deserialize a uint64 ID sent as a JSON number or string into a `String`.
pub(crate) fn de_opt_id<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: Deserializer<'de>,
{
    let value = Option::<serde_json::Value>::deserialize(deserializer)?;
    Ok(match value {
        Some(serde_json::Value::Number(n)) => Some(n.to_string()),
        Some(serde_json::Value::String(s)) if !s.trim().is_empty() => Some(s.trim().to_string()),
        _ => None,
    })
}

/// `ref_msg.partial_text`: the user quoted only part of a message.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PartialText {
    #[serde(default)]
    pub start: String,
    #[serde(default)]
    pub end: String,
    #[serde(default)]
    pub startindex: usize,
    #[serde(default)]
    pub endindex: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quotemd5: Option<String>,
}

fn nth_index(text: &str, value: &str, occurrence: usize, from: usize) -> Option<usize> {
    if value.is_empty() || from > text.len() {
        return None;
    }
    let mut pos = from;
    for i in 0..=occurrence {
        pos += text.get(pos..)?.find(value)?;
        if i < occurrence {
            pos += value.len();
        }
    }
    Some(pos)
}

fn candidate(full: &str, p: &PartialText, relative: bool) -> Option<String> {
    let start = nth_index(full, &p.start, p.startindex, 0)?;
    let end = if relative {
        nth_index(full, &p.end, p.endindex, start + p.start.len())?
    } else {
        nth_index(full, &p.end, p.endindex, 0)?
    };
    if end < start {
        return None;
    }
    full.get(start..end + p.end.len()).map(str::to_string)
}

/// Cut the quoted part out of the full message text.
///
/// `endindex` is seen both as a global and as a relative occurrence count;
/// `quotemd5`, when present, picks the right one. Ported from openclaw-weixin.
pub fn resolve_partial_quote(full: &str, p: &PartialText) -> Option<String> {
    if full.is_empty() || p.start.is_empty() || p.end.is_empty() {
        return None;
    }
    let mut candidates: Vec<String> = Vec::new();
    for relative in [false, true] {
        if let Some(c) = candidate(full, p, relative) {
            if !candidates.contains(&c) {
                candidates.push(c);
            }
        }
    }
    match p.quotemd5.as_deref().map(str::to_ascii_lowercase) {
        None => candidates.into_iter().next(),
        Some(want) => candidates
            .into_iter()
            .find(|c| hex::encode(Md5::digest(c.as_bytes())) == want),
    }
}

#[derive(Debug, Clone)]
struct CachedMessage {
    text: String,
    kind: ContentType,
    from_bot: bool,
}

/// Recent messages by server ID, oldest evicted first.
///
/// Newer WeChat clients send only the ID of a quoted message. The bot keeps
/// the messages it receives and sends here so it can fill
/// [`QuotedMessage::text`]. It does not survive a restart.
pub(crate) struct MessageCache {
    max: usize,
    inner: Mutex<(HashMap<String, CachedMessage>, VecDeque<String>)>,
}

impl MessageCache {
    pub(crate) fn new(max: usize) -> Self {
        Self {
            max,
            inner: Mutex::new((HashMap::new(), VecDeque::new())),
        }
    }

    pub(crate) fn put(&self, id: Option<&str>, text: &str, kind: ContentType, from_bot: bool) {
        let Some(id) = id.filter(|id| !id.is_empty()) else {
            return;
        };
        if self.max == 0 {
            return;
        }
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let (map, order) = &mut *guard;
        if map.contains_key(id) {
            order.retain(|k| k != id);
        }
        map.insert(
            id.to_string(),
            CachedMessage {
                text: text.to_string(),
                kind,
                from_bot,
            },
        );
        order.push_back(id.to_string());
        while order.len() > self.max {
            if let Some(oldest) = order.pop_front() {
                map.remove(&oldest);
            }
        }
    }

    #[cfg(test)]
    pub(crate) fn contains(&self, id: &str) -> bool {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.0.contains_key(id)
    }

    /// Fill a quoted message's text and type from the cache.
    pub(crate) fn resolve(&self, quoted: &mut QuotedMessage) {
        let Some(id) = quoted.message_id.as_deref() else {
            return;
        };
        let hit = {
            let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.0.get(id).cloned()
        };
        let Some(hit) = hit else {
            return;
        };
        quoted.from_bot = Some(hit.from_bot);
        if quoted.content_type.is_none() {
            quoted.content_type = Some(hit.kind);
        }
        if quoted.text.is_none() {
            let part = quoted
                .partial_text
                .as_ref()
                .and_then(|p| resolve_partial_quote(&hit.text, p));
            quoted.text = Some(part.unwrap_or(hit.text));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::GetUpdatesResponse;
    use crate::types::IncomingMessage;

    // Shape from issue #112: an ID-only quote whose message_item has type 0,
    // and a message_id above 2^63.
    const ID_ONLY_QUOTE: &str = r#"{"ret":0,"get_updates_buf":"c","msgs":[{
        "message_id": 18446744073709551615,
        "from_user_id": "u@im.wechat", "to_user_id": "b@im.bot", "client_id": "c",
        "create_time_ms": 1700000100000, "message_type": 1, "message_state": 2,
        "context_token": "ctx",
        "item_list": [{
            "type": 1, "msg_id": "v1:1",
            "ref_msg": {"message_item": {"type": 0, "msg_id": "9000000000000000000"}},
            "text_item": {"text": "quote"}
        }, {"type": 99}]
    }]}"#;

    #[test]
    fn decodes_id_only_quote_and_unknown_item_types() {
        let resp: GetUpdatesResponse = serde_json::from_str(ID_ONLY_QUOTE).unwrap();
        let msg = IncomingMessage::from_wire(&resp.msgs[0]).unwrap();
        assert_eq!(msg.message_id.as_deref(), Some("18446744073709551615"));
        let q = msg.quoted.unwrap();
        assert_eq!(q.message_id.as_deref(), Some("9000000000000000000"));
        assert_eq!(q.text, None);
        assert_eq!(q.content_type, None);
        assert_eq!(msg.text, "quote");
    }

    #[test]
    fn svr_id_wins() {
        let raw = ID_ONLY_QUOTE.replace(r#""ref_msg": {"#, r#""ref_msg": {"svr_id": 42, "#);
        let resp: GetUpdatesResponse = serde_json::from_str(&raw).unwrap();
        let msg = IncomingMessage::from_wire(&resp.msgs[0]).unwrap();
        assert_eq!(msg.quoted.unwrap().message_id.as_deref(), Some("42"));
    }

    #[test]
    fn cache_resolves_and_evicts() {
        let cache = MessageCache::new(2);
        cache.put(
            Some("9000000000000000000"),
            "original",
            ContentType::Text,
            true,
        );
        let mut q = QuotedMessage {
            message_id: Some("9000000000000000000".into()),
            ..Default::default()
        };
        cache.resolve(&mut q);
        assert_eq!(q.text.as_deref(), Some("original"));
        assert_eq!(q.from_bot, Some(true));
        cache.put(Some("a"), "a", ContentType::Text, false);
        cache.put(Some("b"), "b", ContentType::Text, false);
        assert!(!cache.contains("9000000000000000000"));
    }

    #[test]
    fn partial_quote() {
        let p = PartialText {
            start: "two".into(),
            end: "four".into(),
            startindex: 1,
            endindex: 0,
            quotemd5: None,
        };
        assert_eq!(
            resolve_partial_quote("one two three two four", &p).as_deref(),
            Some("two four")
        );
    }
}
