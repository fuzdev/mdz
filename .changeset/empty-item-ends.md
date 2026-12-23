---
'@fuzdev/mdz': patch
---

fix: `MdzStreamParser` ends an empty list item at its marker when a paragraph in it is discarded, as `mdz_parse` does
