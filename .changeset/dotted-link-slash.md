---
'@fuzdev/mdz': patch
---

fix: `mdz_resolve_relative_path`, and so a relative link with a `base`, ends in a slash when the path ends in a `.` or `..` segment, like `[up](..)`
