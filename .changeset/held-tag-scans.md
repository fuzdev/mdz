---
'@fuzdev/mdz': patch
---

fix: `MdzStreamParser` no longer rescans a long tag name, a run of spaces in a tag, or a later attribute value on every chunk
