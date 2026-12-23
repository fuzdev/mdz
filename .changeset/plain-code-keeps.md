---
'@fuzdev/mdz': patch
---

fix: `MdzStreamParser` keeps a paragraph of only blank inline code, and drops the extra newline from an unclosed fence in a list item, as `mdz_parse` does
