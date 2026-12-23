---
'@fuzdev/mdz': patch
---

fix: `mdz_from_tsdoc` ends the first word, and the URL of a `{@link url text}`, at any whitespace, and adds no backticks to a first word or a `{@link}` name that has them already
