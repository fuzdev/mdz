---
"@fuzdev/mdz": patch
---

fix: a node ending at a blockquote line boundary no longer ends past the next line's `>` prefix (`> q\n> - x` gives the paragraph `[2, 3)`, not `[2, 5)`), and `MdzStreamParser` now matches `mdz_parse` on a quote ending in a bare `>`; affects `start`/`end` offsets only
