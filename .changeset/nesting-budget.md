---
'@fuzdev/mdz': minor
---

break: nesting is capped at 32 levels, counting blockquotes, list levels, links, and tags together, so deep quotes and lists no longer crash the parser, or an ordinary page that renders them; past the cap a `>`, list marker, `[`, or `<tag>` is shown as text in `mdz_parse`, `MdzStreamParser`, and `svelte_preprocess_mdz` alike, and in a list item a line with such a `>` or marker becomes a paragraph; when streamed, unclosed tags such as `Vec<T>` count too, so 32 of them in a paragraph leave a later link or tag as text; links and tags alone were capped at 100, and the `MAX_INLINE_NESTING_DEPTH` export is now `MAX_NESTING_DEPTH`
