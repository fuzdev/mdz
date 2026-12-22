<!--
@component
Configures every `Mdz` and `MdzStream` inside it, by setting the contexts in
`mdz_contexts.ts`. A prop left `undefined` falls back to an enclosing `MdzRoot`'s value. One
that's set replaces that value: `components` and `elements` aren't merged.

Precompiled content doesn't see it (see `svelte_preprocess_mdz`).
-->

<script lang="ts">
	import type { Snippet } from 'svelte';

	import {
		mdz_base_context,
		mdz_code_context,
		mdz_codeblock_context,
		mdz_components_context,
		mdz_elements_context,
		mdz_set_context_with_fallback,
		type MdzCodeComponent,
		type MdzCodeblockComponent,
		type MdzComponents,
		type MdzElements
	} from './mdz_contexts.ts';

	const {
		base,
		components,
		elements,
		code,
		codeblock,
		children
	}: {
		/** The path that relative links resolve against (see `mdz_base_context`). */
		base?: string;
		components?: MdzComponents;
		elements?: MdzElements;
		/** Renders inline code, in place of `<code>`. */
		code?: MdzCodeComponent;
		/** Renders fenced code blocks, in place of `<pre><code>`. */
		codeblock?: MdzCodeblockComponent;
		children: Snippet;
	} = $props();

	mdz_set_context_with_fallback(mdz_base_context, () => base);
	mdz_set_context_with_fallback(mdz_components_context, () => components);
	mdz_set_context_with_fallback(mdz_elements_context, () => elements);
	mdz_set_context_with_fallback(mdz_code_context, () => code);
	mdz_set_context_with_fallback(mdz_codeblock_context, () => codeblock);
</script>

{@render children()}
