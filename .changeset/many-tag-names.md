---
'@fuzdev/mdz': patch
---

fix: `mdz_parse`, and `MdzStreamParser` in table cells, no longer take quadratic time on unclosed tags with many different names, such as generics in prose
