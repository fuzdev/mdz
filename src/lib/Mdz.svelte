<!--
@component
Renders mdz, from either `content` or the `nodes` of an earlier `mdz_parse`. Passing both or
neither throws in dev. Rest props go on the wrapper element.

An unregistered tag shows as inert text around its content. Set the components, elements, and
code renderers with `MdzRoot`, or with the contexts in `mdz_contexts.ts`. For content that
streams in, use `MdzStream`.
-->

<script lang="ts">
	import type { SvelteHTMLElements } from 'svelte/elements';
	import { DEV } from 'esm-env';

	import { mdz_parse, type MdzNode } from './mdz.ts';
	import MdzNodeView from './MdzNodeView.svelte';
	import { mdz_unwrap_inline } from './mdz_helpers.ts';
	import {
		mdz_base_context,
		mdz_set_context_with_fallback,
		type MdzWhitespace
	} from './mdz_contexts.ts';

	const {
		content,
		nodes: nodes_prop,
		inline = false,
		whitespace,
		base,
		source_offsets = false,
		...rest
	}: (SvelteHTMLElements['div'] | SvelteHTMLElements['span']) & {
		/**
		 * Renders a `span` wrapper and unwraps a lone paragraph, so the content can sit inside
		 * other text. Multiple blocks still render as blocks.
		 */
		inline?: boolean;
		/**
		 * Sets `white-space` on the wrapper. When omitted, the wrapper inherits its value, so
		 * newlines usually collapse to spaces. Use `pre-line` to render each as a line break.
		 */
		whitespace?: MdzWhitespace;
		/** The path that relative links resolve against (see `mdz_base_context`). */
		base?: string;
		/**
		 * Puts each node's `start` and `end` on the element rendered for it, as
		 * `data-mdz-start` and `data-mdz-end`, to map the output back to the source for editor
		 * scroll sync or click-to-source. They index `content`, or the string that `nodes` was
		 * parsed from.
		 *
		 * Elements nest and can share a `start`, like a paragraph and its first link, so match
		 * by element and both offsets. Text has none, and neither does the placeholder of an
		 * unregistered tag. Registered components get none, injected `code` and `codeblock`
		 * components get them as props (`MdzSourceOffsetProps`), and a nested `Mdz` needs its
		 * own switch.
		 *
		 * @default false
		 */
		source_offsets?: boolean;
	} & // exactly one of `content`, parsed at render, or `nodes`, a tree that's
		// already parsed
		(
			{ content: string; nodes?: undefined } | { content?: undefined; nodes: Array<MdzNode> }
		) = $props();

	mdz_set_context_with_fallback(mdz_base_context, () => base);

	const nodes = $derived.by(() => {
		if (DEV && (content === undefined) === (nodes_prop === undefined)) {
			throw new Error('Mdz: pass exactly one of `content` or `nodes`');
		}
		const parsed = nodes_prop ?? mdz_parse(content ?? '');
		return inline ? mdz_unwrap_inline(parsed) : parsed;
	});
</script>

<svelte:element this={inline ? 'span' : 'div'} {...rest} style:white-space={whitespace}>
	<MdzNodeView {nodes} {source_offsets} />
</svelte:element>
