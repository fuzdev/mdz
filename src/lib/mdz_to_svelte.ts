/**
 * Renders `MdzNode` trees to Svelte markup at build time, for `svelte_preprocess_mdz`.
 *
 * The markup renders what `MdzNodeView.svelte` does for the same configuration, and a change to
 * one belongs in the other. Only the runtime puts each registered component in an error boundary,
 * shows a placeholder for an unregistered tag, and can add source offsets to its output.
 *
 * @module
 */

import { UnreachableError } from '@fuzdev/fuz_util/error.ts';
import { escape_svelte_text } from '@fuzdev/fuz_util/svelte_preprocess_helpers.ts';
import { escape_js_string } from '@fuzdev/fuz_util/string.ts';

import type { MdzNode, MdzNodeTableRow } from './mdz.ts';
import type { MdzComponentProps } from './mdz_contexts.ts';
import {
	mdz_is_void_element,
	mdz_classify_link,
	mdz_filter_element_attributes,
	mdz_filter_component_attributes,
	ALLOWED_ELEMENT_ATTRIBUTES
} from './mdz_helpers.ts';

/**
 * A build-time component registry entry: an import path, or an import path plus the attribute
 * names passed as props (see `MdzComponentProps`).
 */
export type MdzComponentImport = string | { path: string; props?: MdzComponentProps };

/**
 * Formats attributes as Svelte markup, each with a leading space. A `true` becomes
 * `name={true}` rather than a bare name, which would compile to `name=""` where the runtime
 * views spread `true`, and `aria-hidden` renders the two differently.
 */
const format_attributes = (entries: Array<[string, string | true]>): string => {
	let out = '';
	for (const [name, value] of entries) {
		out += value === true ? ` ${name}={true}` : ` ${name}={'${escape_js_string(value)}'}`;
	}
	return out;
};

export interface MdzToSvelteResult {
	/** The Svelte markup. Unconfigured tags are missing from it (see `has_unconfigured_tags`). */
	markup: string;

	/** The imports that `markup` needs, by local name. */
	imports: Map<string, { path: string; kind: 'default' | 'named' }>;

	/**
	 * Whether `markup` is missing a tag, with its children, that the runtime would show a
	 * placeholder for, because `components` or `elements` doesn't allow it. Don't use `markup`
	 * when this is `true`.
	 */
	has_unconfigured_tags: boolean;
}

/** Whether a char is whitespace that the Svelte compiler trims and collapses in template text. */
const is_template_whitespace = (char: string | undefined): boolean =>
	char === ' ' || char === '\t' || char === '\r' || char === '\n';

/**
 * Emits a whitespace run, as an expression when the Svelte compiler would otherwise change it.
 * Only a single space beside a sibling survives as template text: fragment edges are trimmed,
 * and longer runs collapse.
 */
const render_whitespace = (whitespace: string, has_sibling: boolean): string =>
	whitespace === '' || (whitespace === ' ' && has_sibling)
		? whitespace
		: `{'${escape_js_string(whitespace)}'}`;

/**
 * Emits text so that it survives the Svelte compiler's whitespace handling, matching the
 * runtime views' `{text}` expressions. Only the runs at the text's edges need protection.
 *
 * @param has_prev - whether a sibling node precedes the text
 * @param has_next - whether a sibling node follows the text
 */
const render_text = (content: string, has_prev: boolean, has_next: boolean): string => {
	let start = 0;
	while (start < content.length && is_template_whitespace(content[start])) start++;
	if (start === content.length) return render_whitespace(content, has_prev && has_next);
	let end = content.length;
	while (is_template_whitespace(content[end - 1])) end--;
	return (
		render_whitespace(content.slice(0, start), has_prev) +
		escape_svelte_text(content.slice(start, end)) +
		render_whitespace(content.slice(end), has_next)
	);
};

/**
 * An import's local name: the basename of its `.svelte` path, made a capitalized identifier, like
 * `DocsLink` for `docs-link.svelte`. Svelte reads a lowercase tag as an element.
 */
const component_local_name = (import_path: string): string => {
	const name = import_path
		.slice(import_path.lastIndexOf('/') + 1)
		.replace(/\.svelte$/, '')
		.split(/[^$\p{ID_Continue}]+/u)
		.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
		.join('');
	// a name like `404` or `_code` can't be capitalized
	return /^\p{Lu}/u.test(name) ? name : `C${name}`;
};

export interface MdzToSvelteOptions {
	/**
	 * The components usable in the content, by tag name, like the runtime's `MdzComponents`. A
	 * bare import path receives no attributes (`{Note: '#lib/Note.svelte'}`), and the config
	 * form names those passed as props
	 * (`{Alert: {path: '#lib/Alert.svelte', props: ['status']}}`).
	 */
	components: Record<string, MdzComponentImport>;

	/**
	 * The HTML elements usable in the content, like the runtime's `MdzElements`. Only `true`
	 * allows an element.
	 */
	elements: Record<string, boolean>;

	/**
	 * The path that `./` and `../` links resolve against, like `/docs/usage/` (see
	 * `mdz_base_context`). When omitted, their `href` is the reference as written.
	 */
	base?: string;

	/**
	 * Import path of the component for inline code, which receives `reference`. When omitted,
	 * inline code renders as `<code>`.
	 */
	code_component_import?: string;

	/**
	 * Import path of the component for code blocks, which receives `lang` and `content`. When
	 * omitted, they render as `<pre><code>`.
	 */
	codeblock_component_import?: string;
}

/**
 * The local names of the code renderers' imports (see `component_local_name`), with a number added
 * when a component of another path has the name.
 *
 * The names depend on the options alone, not the content, because `svelte_preprocess_mdz` merges
 * the imports of several calls by name.
 */
const resolve_renderer_names = (
	options: MdzToSvelteOptions
): { code_name: string; codeblock_name: string } => {
	const paths: Map<string, string> = new Map();
	for (const [name, entry] of Object.entries(options.components)) {
		paths.set(name, typeof entry === 'string' ? entry : entry.path);
	}
	const resolve_name = (import_path: string | undefined): string => {
		if (!import_path) return '';
		const base_name = component_local_name(import_path);
		let name = base_name;
		for (let i = 2; paths.has(name) && paths.get(name) !== import_path; i++) {
			name = `${base_name}_${i}`;
		}
		paths.set(name, import_path);
		return name;
	};
	return {
		code_name: resolve_name(options.code_component_import),
		codeblock_name: resolve_name(options.codeblock_component_import)
	};
};

/** Renders `MdzNode`s to Svelte markup, along with the imports it needs. */
export const mdz_to_svelte = (
	nodes: Array<MdzNode>,
	options: MdzToSvelteOptions
): MdzToSvelteResult => {
	const { components, elements, base, code_component_import, codeblock_component_import } = options;
	const imports: Map<string, { path: string; kind: 'default' | 'named' }> = new Map();
	const { code_name, codeblock_name } = resolve_renderer_names(options);
	let has_unconfigured_tags = false;

	const render_nodes = (children: Array<MdzNode>): string => {
		return children.map((child, i) => render_node(child, i > 0, i < children.length - 1)).join('');
	};

	const render_node = (node: MdzNode, has_prev: boolean, has_next: boolean): string => {
		switch (node.type) {
			case 'Text':
				return render_text(node.content, has_prev, has_next);

			case 'Code': {
				if (!code_component_import) {
					return `<code>${render_text(node.content, false, false)}</code>`;
				}
				imports.set(code_name, { path: code_component_import, kind: 'default' });
				return `<${code_name} reference={'${escape_js_string(node.content)}'} />`;
			}

			case 'Codeblock': {
				const lang_attr =
					node.lang === null ? 'lang={null}' : `lang={'${escape_js_string(node.lang)}'}`;
				if (!codeblock_component_import) {
					return `<pre><code>${escape_svelte_text(node.content)}</code></pre>`;
				}
				imports.set(codeblock_name, { path: codeblock_component_import, kind: 'default' });
				return `<${codeblock_name} ${lang_attr} content={'${escape_js_string(node.content)}'} />`;
			}

			case 'Bold':
				return `<strong>${render_nodes(node.children)}</strong>`;

			case 'Italic':
				return `<em>${render_nodes(node.children)}</em>`;

			case 'Strikethrough':
				return `<s>${render_nodes(node.children)}</s>`;

			case 'Link': {
				const children_markup = render_nodes(node.children);
				// safety gate + resolve-vs-raw classification shared with the runtime
				// views via `mdz_classify_link`, so the three renderers can't drift
				// (an unsafe `javascript:`/`data:` ref renders as plain children, no
				// `<a>` — defense in depth, since `mdz_to_svelte` is a public entry
				// callable with hand-built trees that never went through `mdz_parse`)
				const link = mdz_classify_link(node.reference, node.link_type, base);
				if (link.kind === 'unsafe') return children_markup;
				if (link.kind === 'resolve') {
					imports.set('resolve', { path: '$app/paths', kind: 'named' });
					return `<a href={resolve('${escape_js_string(link.path)}')}>${children_markup}</a>`;
				}
				if (link.kind === 'external') {
					return `<a href={'${escape_js_string(link.href)}'} target="_blank" rel="noopener">${children_markup}</a>`;
				}
				return `<a href={'${escape_js_string(link.href)}'}>${children_markup}</a>`;
			}

			case 'Paragraph':
				return `<p>${render_nodes(node.children)}</p>`;

			case 'List': {
				const tag = node.ordered ? 'ol' : 'ul';
				const start_attr =
					node.ordered && node.start_number !== undefined && node.start_number !== 1
						? ` start={${node.start_number}}`
						: '';
				return `<${tag}${start_attr}>${render_nodes(node.children)}</${tag}>`;
			}

			case 'ListItem':
				return `<li>${render_nodes(node.children)}</li>`;

			case 'Blockquote':
				return `<blockquote>${render_nodes(node.children)}</blockquote>`;

			case 'Table': {
				const { align } = node;
				const render_row = (row: MdzNodeTableRow, tag: 'th' | 'td'): string => {
					let cells = '';
					// normalize to the column count: pad short rows, ignore extra cells
					for (let i = 0; i < align.length; i++) {
						const a = align[i];
						const style = a ? ` style="text-align:${a}"` : '';
						const cell = row.children[i];
						cells += `<${tag}${style}>${cell ? render_nodes(cell.children) : ''}</${tag}>`;
					}
					return `<tr>${cells}</tr>`;
				};
				// by grammar the header row is always first, and the only one
				let out = '<table>';
				const header_row = node.children[0]?.header ? node.children[0] : undefined;
				if (header_row) out += '<thead>' + render_row(header_row, 'th') + '</thead>';
				let body = '';
				for (const row of node.children) if (!row.header) body += render_row(row, 'td');
				if (body) out += '<tbody>' + body + '</tbody>';
				return out + '</table>';
			}

			case 'TableRow':
			case 'TableCell':
				// rendered within their `Table`; never reached through `render_nodes`
				throw new Error(`mdz: ${node.type} must render within a Table`);

			case 'Hr':
				return '<hr />';

			case 'Heading': {
				// matches MdzNodeView's `id={node.id || undefined}` — the slugified
				// fragment anchor, omitted when the text has no sluggable characters
				const id_attr = node.id ? ` id={'${escape_js_string(node.id)}'}` : '';
				return `<h${node.level}${id_attr}>${render_nodes(node.children)}</h${node.level}>`;
			}

			case 'Element': {
				if (elements[node.name] !== true) {
					has_unconfigured_tags = true;
					return '';
				}
				// filter via the SAME helper the node views use, so precompiled and
				// runtime output stay identical
				const attrs_str = format_attributes(
					Object.entries(
						mdz_filter_element_attributes(node.name, node.attributes, ALLOWED_ELEMENT_ATTRIBUTES)
					)
				);
				if (mdz_is_void_element(node.name)) {
					// void elements cannot have content — any parsed children are dropped
					return `<${node.name}${attrs_str} />`;
				}
				return `<${node.name}${attrs_str}>${render_nodes(node.children)}</${node.name}>`;
			}

			case 'Component': {
				const entry = components[node.name];
				if (!entry) {
					has_unconfigured_tags = true;
					return '';
				}
				const { path, props } =
					typeof entry === 'string' ? { path: entry, props: undefined } : entry;
				imports.set(node.name, { path, kind: 'default' });
				// filter via the SAME helper the node views use
				const attrs_str = format_attributes(
					Object.entries(mdz_filter_component_attributes(node.name, node.attributes, props))
				);
				return `<${node.name}${attrs_str}>${render_nodes(node.children)}</${node.name}>`;
			}

			default:
				throw new UnreachableError(node);
		}
	};

	const markup = render_nodes(nodes);
	return { markup, imports, has_unconfigured_tags };
};
