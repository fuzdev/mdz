---
'@fuzdev/mdz': patch
---

fix: a `[` or `<` stays text when its link's text would run past its heading, list item, or table cell, or its attribute value past its table cell, instead of merging items or repeating a cell's text. The heading and list item cases were only in `mdz_parse`, where a `[` left open in a paragraph also no longer stops a link in the heading, list item, or table cell after it
