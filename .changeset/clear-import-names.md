---
'@fuzdev/mdz': patch
---

fix: `svelte_preprocess_mdz` leaves an `Mdz` for the runtime when its markup needs an import whose name the file uses for something else, such as a local `resolve`, instead of rendering the wrong component or declaring the name twice. It reuses an import in the module script, and keeps the `Mdz` import when `components` registers it. It no longer drops an import the markup needs when `MdzPrecompiled` is already imported, or when it removes two `Mdz` imports
