---
'@fuzdev/mdz': patch
---

fix: `mdz_parse` opens an ordered list that starts at any number right after a table, as `MdzStreamParser` does, instead of leaving a line like `2. a` there as text
