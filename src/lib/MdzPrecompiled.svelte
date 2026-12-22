<!--
@component
The wrapper that `svelte_preprocess_mdz` replaces `Mdz` with, holding the markup compiled
from its content. Not meant for direct use.
-->

<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { SvelteHTMLElements } from 'svelte/elements';

	import type { MdzWhitespace } from './mdz_contexts.ts';

	const {
		inline = false,
		whitespace,
		children,
		...rest
	}: (SvelteHTMLElements['div'] | SvelteHTMLElements['span']) & {
		/**
		 * Renders a `span` wrapper. The preprocessor has already unwrapped a lone
		 * paragraph in `children`, matching `Mdz`.
		 */
		inline?: boolean;
		/**
		 * Sets `white-space` on the wrapper. When omitted, the wrapper inherits its value, so
		 * newlines usually collapse to spaces. Use `pre-line` to render each as a line break.
		 */
		whitespace?: MdzWhitespace;
		/** Absent for empty content, which compiles to no children. */
		children?: Snippet;
	} = $props();
</script>

<svelte:element this={inline ? 'span' : 'div'} {...rest} style:white-space={whitespace}>
	{@render children?.()}
</svelte:element>
