---
'@fuzdev/mdz': patch
---

fix: `mdz_to_svelte` and `svelte_preprocess_mdz` import components that share a filename under their own names, such as `Code` and `Code_2`, instead of rendering one in place of the other
