---
'@fuzdev/mdz': patch
---

fix: `mdz_to_svelte` and `svelte_preprocess_mdz` import a code renderer under a component name whatever its filename, such as `DocsLink` for `docs-link.svelte`
