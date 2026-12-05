---
"@fuzdev/mdz": minor
---

break: `**`, `_`, and `~~` share one boundary rule — an opener can't follow a word char or precede whitespace, a closer can't follow whitespace or precede a word char, and the first closer candidate decides — so intraword and inner-spaced emphasis is now literal in `mdz_parse`, `MdzStreamParser`, and `svelte_preprocess_mdz` alike (`foo**bar**baz`, `a~~b~~c`, `**404**s`, `** x **`, `_ x _`, `2 ** 3 ** 4`); move the delimiters to word boundaries, or use a registered `<strong>`/`<em>` element for intraword emphasis; a stray delimiter no longer pairs a closer with the next opener, so `a ** b **c**` bolds only `c`; renames the `check_close_word_boundary` export to `check_close_boundary`, replaces `is_italic_boundary_blocker` with `is_delimiter_outer_blocker` and adds `is_delimiter_inner_blocker`, and `scan_closer_boundary` takes the delimiter
