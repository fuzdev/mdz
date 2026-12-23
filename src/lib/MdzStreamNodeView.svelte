<!--
@component
Renders one `MdzStreamNode` as `node`, or a list of them as `nodes`, with no wrapper element.
The streaming counterpart of `MdzNodeView`.
-->

<script lang="ts">
	import { DEV } from 'esm-env';
	import { resolve } from '$app/paths';

	import {
		mdz_classify_link,
		mdz_is_void_element,
		mdz_filter_element_attributes,
		mdz_filter_component_attributes,
		mdz_component_config,
		mdz_format_unregistered_attributes,
		ALLOWED_ELEMENT_ATTRIBUTES
	} from './mdz_helpers.ts';
	import {
		mdz_components_context,
		mdz_elements_context,
		mdz_base_context,
		mdz_code_context,
		mdz_codeblock_context
	} from './mdz_contexts.ts';
	import type { MdzStreamNode } from './mdz_stream_state.svelte.ts';
	import type { MdzAttribute, MdzTableAlign } from './mdz.ts';

	const {
		node,
		nodes
	}:
		// exactly one of `node`/`nodes` — the array form renders a whole tree
		// through this single component instance (used by `MdzStream`)
		{ node: MdzStreamNode; nodes?: undefined } | { node?: undefined; nodes: Array<MdzStreamNode> } =
		$props();

	const get_components = mdz_components_context.get_maybe();
	const get_elements = mdz_elements_context.get_maybe();
	const get_mdz_base = mdz_base_context.get_maybe();
	const get_code = mdz_code_context.get_maybe();
	const get_codeblock = mdz_codeblock_context.get_maybe();

	// `resolve()`'s pathname branch, widened to runtime strings: the app's `Path` union
	// only types known routes, and mdz references are authored content. Sound because
	// `mdz_classify_link` strips the leading slash, so the call never takes the route-id branch.
	const resolve_pathname = resolve as (pathname: string) => string;

	// While a Code/Codeblock container is open, streamed text accumulates in
	// `children`; `MdzStreamState` collapses it into `content` at close. Joining
	// the children makes the content visible as it streams instead of popping in
	// all at once when the fence closes. After that, `content` holds the same text.
	const streaming_content = (n: MdzStreamNode): string =>
		n.content || n.children.map((c) => c.content).join('');

	// the boundary renders the placeholder silently, so surface the cause in DEV
	const on_component_error = DEV
		? (error: unknown) => console.error('mdz: component failed to render', error)
		: undefined;
</script>

<!-- The tree renders through recursive snippets rather than recursive
component instances — one component (and one set of context reads) per
tree instead of per node. -->
{#if nodes}
	{@render render_children(nodes)}
{:else if node}
	{@render render_node(node)}
{/if}

{#snippet render_node(node: MdzStreamNode)}
	{#if node.type === 'Element'}
		{@const element_config = get_elements?.()?.get(node.name ?? '')}
		{#if element_config === true}
			{@const attrs = mdz_filter_element_attributes(
				node.name ?? '',
				node.attributes ?? [],
				ALLOWED_ELEMENT_ATTRIBUTES
			)}
			{#if mdz_is_void_element(node.name ?? '')}
				<!-- void elements cannot have content — any parsed children are dropped -->
				<svelte:element this={node.name} {...attrs} />
			{:else}
				<svelte:element this={node.name} {...attrs}>
					{#if node.children.length > 0}
						{@render render_children(node.children)}
					{/if}
				</svelte:element>
			{/if}
		{:else}
			{@render render_unregistered_tag(node.name ?? '', node.attributes ?? [], node.children)}
		{/if}
	{:else if node.type === 'Component'}
		{@const entry = get_components?.()?.get(node.name ?? '')}
		{#if entry}
			{@const config = mdz_component_config(entry)}
			{@const props = mdz_filter_component_attributes(
				node.name ?? '',
				node.attributes ?? [],
				config.props
			)}
			<!-- a per-node boundary: a component that throws (say on an unexpected prop
			value) shows its literal placeholder instead of taking down the tree. On the
			server that needs `render`'s `transformError`, or the error propagates -->
			<svelte:boundary onerror={on_component_error}>
				<config.component {...props}>
					{#if node.children.length > 0}
						{@render render_children(node.children)}
					{/if}
				</config.component>
				{#snippet failed()}
					{@render render_unregistered_tag(node.name ?? '', node.attributes ?? [], node.children)}
				{/snippet}
			</svelte:boundary>
		{:else}
			{@render render_unregistered_tag(node.name ?? '', node.attributes ?? [], node.children)}
		{/if}
	{:else if node.type === 'Text'}
		{node.content}
	{:else if node.type === 'Code'}
		{@const Code = get_code?.()}
		{@const code_content = streaming_content(node)}
		{#if Code}
			<Code reference={code_content} />
		{:else}
			<code>{code_content}</code>
		{/if}
	{:else if node.type === 'Bold'}
		<strong>{@render render_children(node.children)}</strong>
	{:else if node.type === 'Italic'}
		<em>{@render render_children(node.children)}</em>
	{:else if node.type === 'Strikethrough'}
		<s>{@render render_children(node.children)}</s>
	{:else if node.type === 'Link' && node.reference === undefined}
		<!-- still open, so where it leads isn't known yet, or whether it's a link -->
		{@render render_children(node.children)}
	{:else if node.type === 'Link'}
		{@const link = mdz_classify_link(node.reference ?? '', node.link_type, get_mdz_base?.())}
		{#if link.kind === 'unsafe'}
			{@render render_children(node.children)}
		{:else if link.kind === 'resolve'}
			<a href={resolve_pathname(link.path)}>{@render render_children(node.children)}</a>
		{:else if link.kind === 'external'}
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
			<a href={link.href} target="_blank" rel="noopener">
				{@render render_children(node.children)}
			</a>
		{:else}
			<!-- fragment/query/relative/bare references aren't under the base, so they skip resolve() -->
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
			<a href={link.href}>{@render render_children(node.children)}</a>
		{/if}
	{:else if node.type === 'Paragraph'}
		<p>{@render render_children(node.children)}</p>
	{:else if node.type === 'List'}
		{#if node.ordered}
			<ol start={node.start_number === 1 ? undefined : node.start_number}>
				{@render render_children(node.children)}
			</ol>
		{:else}
			<ul>{@render render_children(node.children)}</ul>
		{/if}
	{:else if node.type === 'ListItem'}
		<li>{@render render_children(node.children)}</li>
	{:else if node.type === 'Blockquote'}
		<blockquote>{@render render_children(node.children)}</blockquote>
	{:else if node.type === 'Table'}
		{@const align = node.align ?? []}
		<!-- by grammar the header row is always first, and the only one -->
		{@const header_row = node.children[0]?.header ? node.children[0] : undefined}
		<table>
			{#if header_row}
				<thead>
					<tr>
						{@render render_cells(header_row, 'th', align)}
					</tr>
				</thead>
			{/if}
			{#if node.children.length > (header_row ? 1 : 0)}
				<tbody>
					{#each node.children as row (row.id)}
						{#if !row.header}
							<tr>
								{@render render_cells(row, 'td', align)}
							</tr>
						{/if}
					{/each}
				</tbody>
			{/if}
		</table>
	{:else if node.type === 'Hr'}
		<hr />
	{:else if node.type === 'Heading'}
		<svelte:element this={`h${node.level}`} id={node.heading_id || undefined}>
			{@render render_children(node.children)}
		</svelte:element>
	{:else if node.type === 'Codeblock'}
		{@const Codeblock = get_codeblock?.()}
		{@const codeblock_content = streaming_content(node)}
		{#if Codeblock}
			<Codeblock lang={node.lang ?? null} content={codeblock_content} />
		{:else}
			<pre><code>{codeblock_content}</code></pre>
		{/if}
	{/if}
{/snippet}

{#snippet render_children(nodes: Array<MdzStreamNode>)}
	{#each nodes as node (node.id)}
		{@render render_node(node)}
	{/each}
{/snippet}

{#snippet render_cells(row: MdzStreamNode, tag: 'th' | 'td', align: Array<MdzTableAlign>)}
	<!-- normalize to the column count: pad short rows, ignore extra cells -->
	{#each align as a, i (i)}
		{@const cell = row.children[i]}
		<svelte:element this={tag} style={a ? `text-align:${a}` : undefined}>
			{#if cell}{@render render_children(cell.children)}{/if}
		</svelte:element>
	{/each}
{/snippet}

{#snippet render_unregistered_tag(
	name: string,
	attributes: Array<MdzAttribute>,
	children: Array<MdzStreamNode>
)}
	{@const formatted = mdz_format_unregistered_attributes(attributes)}
	{#if children.length > 0}
		<code class="negative_60">&lt;{name}{formatted}&gt;</code>{@render render_children(
			children
		)}<code class="negative_60">&lt;/{name}&gt;</code>
	{:else}
		<code class="negative_60">&lt;{name}{formatted} /&gt;</code>
	{/if}
{/snippet}
