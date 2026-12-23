---
'@fuzdev/mdz': patch
---

fix: link text that runs past the closer of a span around it, like `_[a_ b](/u)`, drops the indent of a list continuation line and unescapes `\|` in a table cell
