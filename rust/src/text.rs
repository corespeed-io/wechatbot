//! Text helpers for WeChat delivery.

/// Full-width low line (U+FF3F). WeChat shows it as a character, not markup.
pub const FULLWIDTH_UNDERSCORE: char = '\u{FF3F}';

/// Keep underscores visible in WeChat.
///
/// WeChat renders bot text as Markdown, so `EPS_manuscript_CN.pdf` shows as
/// `EPSmanuscriptCN.pdf` and `\_` does not help (issue #79). This replaces
/// every `_` outside code spans and fences with the full-width `＿` (U+FF3F).
/// Text the user copies then contains `＿`, not `_`.
pub fn protect_underscores(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find('`') {
        out.push_str(&rest[..start].replace('_', "\u{FF3F}"));
        let tail = &rest[start..];
        let end = if tail.starts_with("```") {
            tail[3..].find("```").map(|i| i + 6)
        } else {
            tail[1..]
                .find(|c| c == '`' || c == '\n')
                .filter(|&i| tail[1 + i..].starts_with('`'))
                .map(|i| i + 2)
        };
        match end {
            Some(len) => {
                out.push_str(&tail[..len]);
                rest = &tail[len..];
            }
            None => {
                out.push('`');
                rest = &tail[1..];
            }
        }
    }
    out.push_str(&rest.replace('_', "\u{FF3F}"));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replaces_outside_code() {
        assert_eq!(
            protect_underscores("EPS_manuscript_CN.pdf"),
            "EPS＿manuscript＿CN.pdf"
        );
        assert_eq!(
            protect_underscores("run `my_func` then ```\na_b\n``` ok_1"),
            "run `my_func` then ```\na_b\n``` ok＿1"
        );
        assert_eq!(protect_underscores("a`b_c"), "a`b＿c");
    }
}
