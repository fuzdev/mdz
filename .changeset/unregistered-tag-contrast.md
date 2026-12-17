---
'@fuzdev/mdz': patch
---

fix: the tag text `MdzNodeView` and `MdzStreamNodeView` show for an unregistered tag takes `negative_60` instead of `color_c_50`, which was under AA contrast in light themes and pinned the error color to red where a theme moves the negative intent off it
