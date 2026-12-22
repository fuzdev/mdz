<!--
@component
Renders mdz as it streams in, from an `MdzStreamState` that the opcodes of an
`MdzStreamParser` are applied to. The streaming counterpart of `Mdz`, with the same contexts.
-->

<script lang="ts">
	import type { SvelteHTMLElements } from 'svelte/elements';

	import MdzStreamNodeView from './MdzStreamNodeView.svelte';
	import {
		mdz_base_context,
		mdz_set_context_with_fallback,
		type MdzWhitespace
	} from './mdz_contexts.ts';
	import type { MdzStreamState } from './mdz_stream_state.svelte.ts';

	const {
		stream,
		inline = false,
		whitespace,
		base,
		...rest
	}: (SvelteHTMLElements['div'] | SvelteHTMLElements['span']) & {
		stream: MdzStreamState;
		/**
		 * Renders a `span` wrapper. Unlike `Mdz`, a lone paragraph keeps its `p`,
		 * because a stream can't know a paragraph is the only block until it ends.
		 */
		inline?: boolean;
		/**
		 * Sets `white-space` on the wrapper. When omitted, the wrapper inherits its value, so
		 * newlines usually collapse to spaces. Use `pre-line` to render each as a line break.
		 */
		whitespace?: MdzWhitespace;
		/** The path that relative links resolve against (see `mdz_base_context`). */
		base?: string;
	} = $props();

	mdz_set_context_with_fallback(mdz_base_context, () => base);
</script>

<svelte:element this={inline ? 'span' : 'div'} {...rest} style:white-space={whitespace}>
	<!-- the array form renders the whole stream through one MdzStreamNodeView
	instance (one set of context reads) instead of one per top-level block -->
	<MdzStreamNodeView nodes={stream.root} />
</svelte:element>
