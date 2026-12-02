package wechatbot

import (
	"regexp"
	"strings"
)

// FullwidthUnderscore is U+FF3F. WeChat shows it as a character, not markup.
const FullwidthUnderscore = "＿"

var codeSpan = regexp.MustCompile("```[\\s\\S]*?```|`[^`\\n]*`")

// ProtectUnderscores keeps underscores visible in WeChat.
//
// WeChat renders bot text as Markdown, so "EPS_manuscript_CN.pdf" shows as
// "EPSmanuscriptCN.pdf" and `\_` does not help (issue #79). This replaces
// every "_" outside code spans and fences with the full-width "＿" (U+FF3F).
// Text the user copies then contains "＿", not "_".
func ProtectUnderscores(text string) string {
	var b strings.Builder
	last := 0
	for _, m := range codeSpan.FindAllStringIndex(text, -1) {
		b.WriteString(strings.ReplaceAll(text[last:m[0]], "_", FullwidthUnderscore))
		b.WriteString(text[m[0]:m[1]])
		last = m[1]
	}
	b.WriteString(strings.ReplaceAll(text[last:], "_", FullwidthUnderscore))
	return b.String()
}
