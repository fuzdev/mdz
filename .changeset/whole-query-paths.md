---
'@fuzdev/mdz': patch
---

fix: `mdz_resolve_relative_path`, and so a relative link with a `base`, keeps a query or fragment as written, and returns `/` for the root instead of an empty string
