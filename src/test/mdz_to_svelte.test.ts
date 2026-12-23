import { test, assert, describe } from 'vitest';

import { escape_svelte_text } from '@fuzdev/fuz_util/svelte_preprocess_helpers.ts';
import { escape_js_string } from '@fuzdev/fuz_util/string.ts';

import { mdz_parse, type MdzNode } from '#lib/mdz.ts';
import {
	mdz_to_svelte,
	type MdzToSvelteOptions,
	type MdzToSvelteResult,
	type MdzComponentImport
} from '#lib/mdz_to_svelte.ts';

/** Renderer imports matching the docs site: inline code → DocsLink, codeblocks → fuz_code's Code. */
const DOCS_RENDERER_IMPORTS: Pick<
	MdzToSvelteOptions,
	'code_component_import' | 'codeblock_component_import'
> = {
	code_component_import: '@fuzdev/fuz_ui/DocsLink.svelte',
	codeblock_component_import: '@fuzdev/fuz_code/Code.svelte'
};

/** Parses mdz content and converts to Svelte markup in one step. */
const convert = (
	content: string,
	components: Record<string, MdzComponentImport> = {},
	elements: Record<string, boolean> = {},
	renderer_imports: Pick<
		MdzToSvelteOptions,
		'code_component_import' | 'codeblock_component_import'
	> = {}
): MdzToSvelteResult =>
	mdz_to_svelte(mdz_parse(content), { components, elements, ...renderer_imports });

/** Asserts that an import exists with the expected path and kind. */
const assert_import = (
	result: MdzToSvelteResult,
	name: string,
	path: string,
	kind: 'default' | 'named'
): void => {
	assert.ok(result.imports.has(name), `expected import '${name}'`);
	const info = result.imports.get(name)!;
	assert.equal(info.path, path);
	assert.equal(info.kind, kind);
};

describe('escape_svelte_text', () => {
	test('escapes opening curly brace', () => {
		assert.equal(escape_svelte_text('{'), "{'{'}");
	});

	test('escapes closing curly brace', () => {
		assert.equal(escape_svelte_text('}'), "{'}'}");
	});

	test('escapes less-than sign', () => {
		assert.equal(escape_svelte_text('<'), '&lt;');
	});

	test('escapes ampersand', () => {
		assert.equal(escape_svelte_text('&'), '&amp;');
	});

	test('escapes mixed special characters', () => {
		assert.equal(escape_svelte_text('{foo} < bar & baz'), "{'{'}foo{'}'} &lt; bar &amp; baz");
	});

	test('returns empty string unchanged', () => {
		assert.equal(escape_svelte_text(''), '');
	});

	test('returns string without special chars unchanged', () => {
		assert.equal(escape_svelte_text('hello world'), 'hello world');
	});

	test('regression: single-pass prevents sequential replace corruption', () => {
		// With sequential .replace() calls, {foo} would corrupt to {'{'{'}'} foo{'}'}
		// because the } in {'{'} from the first replace gets caught by the second replace.
		// Single-pass correctly produces {'{'}foo{'}'}.
		assert.equal(escape_svelte_text('{foo}'), "{'{'}foo{'}'}");
	});

	test('handles Svelte-like syntax in text', () => {
		assert.equal(
			escape_svelte_text('Use {#if} for conditionals'),
			"Use {'{'}#if{'}'} for conditionals"
		);
	});

	test('handles multiple adjacent special characters', () => {
		assert.equal(escape_svelte_text('{}'), "{'{'}{'}'}");
		assert.equal(escape_svelte_text('<<'), '&lt;&lt;');
		assert.equal(escape_svelte_text('&&'), '&amp;&amp;');
	});

	test('preserves whitespace including newlines', () => {
		assert.equal(escape_svelte_text('line 1\nline 2'), 'line 1\nline 2');
		assert.equal(escape_svelte_text('\t\tindented'), '\t\tindented');
	});

	test('does not escape greater-than sign', () => {
		assert.equal(escape_svelte_text('a > b'), 'a > b');
	});

	test('handles HTML entity-like content', () => {
		// If mdz text contains &amp; literally, it must be escaped to &amp;amp;
		// so the browser renders &amp; (matching runtime behavior).
		assert.equal(escape_svelte_text('&amp;'), '&amp;amp;');
		assert.equal(escape_svelte_text('&lt;'), '&amp;lt;');
	});
});

describe('mdz_to_svelte', () => {
	describe('text nodes', () => {
		test('renders plain text', () => {
			const result = convert('hello world');
			assert.equal(result.markup, '<p>hello world</p>');
			assert.equal(result.imports.size, 0);
			assert.equal(result.has_unconfigured_tags, false);
		});

		test('escapes special characters in text', () => {
			const result = convert('Use {#if} for conditionals');
			assert.equal(result.markup, "<p>Use {'{'}#if{'}'} for conditionals</p>");
		});

		test('escapes ampersand in text', () => {
			const result = convert('a & b');
			assert.equal(result.markup, '<p>a &amp; b</p>');
		});

		test.each([
			['a leading space', ' a', "<p>{' '}a</p>"],
			['a space before an element keeps template text', 'a **b**', '<p>a <strong>b</strong></p>'],
			['a space between elements', '**a** **b**', '<p><strong>a</strong> <strong>b</strong></p>'],
			[
				'a space at the start of an element',
				'[ a](/u)',
				"<p><a href={resolve('u')}>{' '}a</a></p>"
			],
			['a newline before an element', 'a\n**b**', "<p>a{'\\n'}<strong>b</strong></p>"],
			['interior whitespace stays template text', 'a  b\nc', '<p>a  b\nc</p>']
		])('emits %s', (_label, input, expected) => {
			assert.equal(convert(input).markup, expected);
		});
	});

	describe('code nodes', () => {
		test('renders inline code as a plain <code> by default', () => {
			const result = convert('`some_fn`');
			assert.ok(result.markup.includes('<code>some_fn</code>'));
			assert.equal(result.imports.size, 0);
		});

		test('renders inline code via the configured component', () => {
			const result = convert('`some_fn`', {}, {}, DOCS_RENDERER_IMPORTS);
			assert.ok(result.markup.includes("<DocsLink reference={'some_fn'} />"));
			assert_import(result, 'DocsLink', '@fuzdev/fuz_ui/DocsLink.svelte', 'default');
		});

		test('escapes special chars in default inline code', () => {
			const result = convert('`a < b & c`');
			assert.ok(result.markup.includes('<code>a &lt; b &amp; c</code>'));
		});

		test('escapes special chars in configured code reference', () => {
			const result = convert("`it's`", {}, {}, DOCS_RENDERER_IMPORTS);
			assert.ok(result.markup.includes("reference={'it\\'s'}"));
		});

		test('deduplicates configured code import across multiple code nodes', () => {
			const result = convert('`fn_a` and `fn_b`', {}, {}, DOCS_RENDERER_IMPORTS);
			assert_import(result, 'DocsLink', '@fuzdev/fuz_ui/DocsLink.svelte', 'default');
			assert.equal(result.imports.size, 1);
		});
	});

	describe('codeblock nodes', () => {
		test('renders codeblock as plain <pre><code> by default', () => {
			const result = convert('```ts\nconst x = 1;\n```');
			assert.ok(result.markup.includes('<pre><code>const x = 1;</code></pre>'));
			assert.equal(result.imports.size, 0);
		});

		test('renders codeblock via the configured component', () => {
			const result = convert('```ts\nconst x = 1;\n```', {}, {}, DOCS_RENDERER_IMPORTS);
			assert.ok(result.markup.includes('<Code'));
			assert.ok(result.markup.includes("lang={'ts'}"));
			assert.ok(result.markup.includes("content={'const x = 1;'}"));
			assert_import(result, 'Code', '@fuzdev/fuz_code/Code.svelte', 'default');
		});

		test('renders configured codeblock with null lang', () => {
			const result = convert('```\nsome code\n```', {}, {}, DOCS_RENDERER_IMPORTS);
			assert.ok(result.markup.includes('lang={null}'));
			assert.ok(result.markup.includes("content={'some code'}"));
		});

		test('escapes special chars in default codeblock content', () => {
			const result = convert('```\n{x} & <y>\n```');
			assert.ok(result.markup.includes("{'{'}x{'}'}"));
			assert.ok(result.markup.includes('&amp;'));
			assert.ok(result.markup.includes('&lt;y>'));
		});

		test('escapes special chars in configured codeblock content', () => {
			const result = convert("```ts\nconst x = 'hello';\n```", {}, {}, DOCS_RENDERER_IMPORTS);
			assert.ok(result.markup.includes("content={'const x = \\'hello\\';'}"));
		});

		test('escapes newlines in configured codeblock content', () => {
			const result = convert('```ts\nline 1\nline 2\n```', {}, {}, DOCS_RENDERER_IMPORTS);
			assert.ok(result.markup.includes('line 1\\nline 2'));
		});

		test('escapes backslashes in configured codeblock content', () => {
			const result = convert('```ts\nconst re = /a\\b/;\n```', {}, {}, DOCS_RENDERER_IMPORTS);
			assert.ok(result.markup.includes('a\\\\b'));
		});
	});

	describe('formatting nodes', () => {
		test('renders bold', () => {
			const result = convert('**bold**');
			assert.equal(result.markup, '<p><strong>bold</strong></p>');
		});

		test('renders italic', () => {
			const result = convert('_italic_');
			assert.equal(result.markup, '<p><em>italic</em></p>');
		});

		test('renders strikethrough', () => {
			const result = convert('~~struck~~');
			assert.equal(result.markup, '<p><s>struck</s></p>');
		});

		test('renders nested formatting', () => {
			const result = convert('**bold _italic_ bold**');
			assert.equal(result.markup, '<p><strong>bold <em>italic</em> bold</strong></p>');
		});
	});

	describe('link nodes', () => {
		test('renders internal link with resolve', () => {
			const result = convert('[docs](/docs/foo)');
			assert.ok(result.markup.includes("href={resolve('docs/foo')}"));
			assert.ok(result.markup.includes('>docs</a>'));
			assert_import(result, 'resolve', '$app/paths', 'named');
		});

		test('renders fragment link without resolve', () => {
			const result = convert('[section](#foo)');
			assert.ok(result.markup.includes("href={'#foo'}"));
			assert.ok(!result.imports.has('resolve'));
		});

		test('renders query link without resolve', () => {
			const result = convert('[tab](?tab=1)');
			assert.ok(result.markup.includes("href={'?tab=1'}"));
			assert.ok(!result.imports.has('resolve'));
		});

		test('renders external link', () => {
			const result = convert('[link](https://fuz.dev)');
			assert.ok(result.markup.includes("href={'https://fuz.dev'}"));
			assert.ok(result.markup.includes('target="_blank"'));
			assert.ok(result.markup.includes('rel="noopener"'));
			assert.ok(!result.imports.has('resolve'));
		});

		test('renders auto-detected URL', () => {
			const result = convert('visit https://fuz.dev today');
			assert.ok(result.markup.includes("href={'https://fuz.dev'}"));
			assert.ok(result.markup.includes('target="_blank"'));
		});

		test('leaves a bare absolute path as text', () => {
			const result = convert('see /docs/api');
			assert.equal(result.markup, '<p>see /docs/api</p>');
			assert.equal(result.imports.size, 0);
		});

		test('emits internal paths verbatim in pathname form', () => {
			const result = convert('see [b](/a//b) and [c](/docs?y=1#x//z)');
			assert.ok(result.markup.includes("href={resolve('a//b')}"));
			assert.ok(result.markup.includes("href={resolve('docs?y=1#x//z')}"));
			assert_import(result, 'resolve', '$app/paths', 'named');
		});

		// a markdown link's reference ends at its first `)` and can't hold `[`,
		// so `(group)` and `[x]` segments reach the emitter only in a hand-built
		// tree (or, for `(group)`, a relative path resolved against `base`)
		test('emits `(group)` and `[x]` segments of hand-built trees in pathname form', () => {
			for (const reference of ['/a/(b)/c', '/a/[x]']) {
				const nodes: Array<MdzNode> = [
					{
						type: 'Link',
						reference,
						link_type: 'internal',
						start: 0,
						end: reference.length,
						children: [{ type: 'Text', content: 'x', start: 0, end: 1 }]
					}
				];
				const result = mdz_to_svelte(nodes, { components: {}, elements: {} });
				assert.equal(result.markup, `<a href={resolve('${reference.slice(1)}')}>x</a>`);
			}
		});

		test('collapses a leading `//` to stay under the base', () => {
			const result = convert('[x](//example.com/a)');
			assert.ok(result.markup.includes("href={resolve('example.com/a')}"));
		});

		test('escapes special chars in link reference', () => {
			const result = convert("[docs](/docs/it's)");
			assert.ok(result.markup.includes("resolve('docs/it\\'s')"));
		});

		test('renders link with formatted children', () => {
			const result = convert('[**bold** text](/path)');
			assert.ok(result.markup.includes('<strong>bold</strong> text</a>'));
			assert_import(result, 'resolve', '$app/paths', 'named');
		});

		test('escapes special chars in link children', () => {
			const result = convert('[a & b](/path)');
			assert.ok(result.markup.includes('>a &amp; b</a>'));
		});

		test('unsafe reference renders as plain children, no <a> (defense in depth)', () => {
			// `mdz_parse` rejects unsafe references at parse time, so build the node by
			// hand — `mdz_to_svelte` is a public entry and must not trust its input,
			// matching `MdzNodeView`/`MdzStreamNodeView`. render_parity can't cover this
			// (its fixtures are all `mdz_parse` output, which never carries an unsafe ref).
			const nodes: Array<MdzNode> = [
				{
					type: 'Link',
					// eslint-disable-next-line no-script-url -- the unsafe protocol under test
					reference: 'javascript:alert(1)',
					link_type: 'external',
					children: [{ type: 'Text', content: 'click', start: 0, end: 5 }],
					start: 0,
					end: 20
				}
			];
			const result = mdz_to_svelte(nodes, { components: {}, elements: {} });
			assert.equal(result.markup, 'click');
			// eslint-disable-next-line no-script-url -- asserting the unsafe protocol is absent
			assert.notInclude(result.markup, 'javascript:');
			assert.notInclude(result.markup, '<a');
		});
	});

	describe('block nodes', () => {
		test('renders paragraph', () => {
			const result = convert('hello');
			assert.equal(result.markup, '<p>hello</p>');
		});

		test('renders hr', () => {
			const result = convert('---');
			assert.equal(result.markup, '<hr />');
		});

		test('renders headings at all levels', () => {
			for (let level = 1; level <= 6; level++) {
				const hashes = '#'.repeat(level);
				const result = convert(`${hashes} Title`);
				assert.equal(result.markup, `<h${level} id={'title'}>Title</h${level}>`);
			}
		});

		test('renders heading with inline formatting', () => {
			const result = convert('## **Bold** title');
			assert.equal(result.markup, "<h2 id={'bold-title'}><strong>Bold</strong> title</h2>");
		});

		test('renders multiple paragraphs', () => {
			const result = convert('first\n\nsecond');
			assert.equal(result.markup, '<p>first</p><p>second</p>');
		});

		test('renders heading with inline code', () => {
			const result = convert('## The `api` method');
			assert.equal(result.markup, "<h2 id={'the-api-method'}>The <code>api</code> method</h2>");
			assert.equal(result.imports.size, 0);
		});

		test('omits the id when the heading has no sluggable characters', () => {
			const result = convert('## !!!');
			assert.equal(result.markup, '<h2>!!!</h2>');
		});
	});

	describe('table nodes', () => {
		test('renders a basic table with thead and tbody', () => {
			const result = convert('| a | b |\n| - | - |\n| 1 | 2 |');
			assert.equal(
				result.markup,
				'<table><thead><tr><th>a</th><th>b</th></tr></thead>' +
					'<tbody><tr><td>1</td><td>2</td></tr></tbody></table>'
			);
		});

		test('renders per-cell alignment as inline style', () => {
			const result = convert('| a | b | c |\n| :- | :-: | -: |\n| 1 | 2 | 3 |');
			assert.equal(
				result.markup,
				'<table><thead><tr>' +
					'<th style="text-align:left">a</th>' +
					'<th style="text-align:center">b</th>' +
					'<th style="text-align:right">c</th>' +
					'</tr></thead><tbody><tr>' +
					'<td style="text-align:left">1</td>' +
					'<td style="text-align:center">2</td>' +
					'<td style="text-align:right">3</td>' +
					'</tr></tbody></table>'
			);
		});

		test('renders a header-only table without a tbody', () => {
			const result = convert('| a | b |\n| - | - |');
			assert.equal(result.markup, '<table><thead><tr><th>a</th><th>b</th></tr></thead></table>');
		});

		test('truncates extra cells and pads short rows to the column count', () => {
			const more = convert('| a | b |\n| - | - |\n| 1 | 2 | 3 |');
			assert.equal(
				more.markup,
				'<table><thead><tr><th>a</th><th>b</th></tr></thead>' +
					'<tbody><tr><td>1</td><td>2</td></tr></tbody></table>'
			);
			const fewer = convert('| a | b |\n| - | - |\n| 1 |');
			assert.equal(
				fewer.markup,
				'<table><thead><tr><th>a</th><th>b</th></tr></thead>' +
					'<tbody><tr><td>1</td><td></td></tr></tbody></table>'
			);
		});

		test('renders inline formatting inside cells', () => {
			const result = convert('| **a** | _b_ |\n| - | - |\n| `c` | d |');
			assert.equal(
				result.markup,
				'<table><thead><tr><th><strong>a</strong></th><th><em>b</em></th></tr></thead>' +
					'<tbody><tr><td><code>c</code></td><td>d</td></tr></tbody></table>'
			);
		});

		test('protects code-span pipes and unescapes `\\|` in cells', () => {
			const result = convert('| `A | B` | a \\| b |\n| - | - |');
			assert.equal(
				result.markup,
				'<table><thead><tr><th><code>A | B</code></th><th>a | b</th></tr></thead></table>'
			);
		});
	});

	describe('element and component nodes', () => {
		test('renders configured element', () => {
			const result = convert('<aside>note</aside>', {}, { aside: true });
			assert.equal(result.markup, '<aside>note</aside>');
			assert.equal(result.has_unconfigured_tags, false);
		});

		test('flags unconfigured element', () => {
			const result = convert('<aside>note</aside>');
			assert.equal(result.has_unconfigured_tags, true);
		});

		test('unconfigured element produces empty markup', () => {
			const result = convert('<aside>note</aside>');
			assert.equal(result.markup, '');
			assert.equal(result.has_unconfigured_tags, true);
		});

		test('renders configured component with import', () => {
			const result = convert('<Alert>warning</Alert>', { Alert: '#lib/Alert.svelte' });
			assert.equal(result.markup, '<Alert>warning</Alert>');
			assert_import(result, 'Alert', '#lib/Alert.svelte', 'default');
			assert.equal(result.has_unconfigured_tags, false);
		});

		test('flags unconfigured component', () => {
			const result = convert('<Foo>text</Foo>');
			assert.equal(result.has_unconfigured_tags, true);
		});

		test('unconfigured component produces empty markup', () => {
			const result = convert('<Foo>text</Foo>');
			assert.equal(result.markup, '');
			assert.equal(result.has_unconfigured_tags, true);
		});

		test('renders self-closing configured element', () => {
			const result = convert('<hr />', {}, { hr: true });
			assert.equal(result.markup, '<hr />');
			assert.equal(result.has_unconfigured_tags, false);
		});

		test('renders void element self-closing', () => {
			const result = convert('line<br />break', {}, { br: true });
			assert.equal(result.markup, '<p>line<br />break</p>');
			assert.equal(result.has_unconfigured_tags, false);
		});

		test('drops children of void elements', () => {
			const result = convert('<br>dropped</br>', {}, { br: true });
			assert.ok(result.markup.includes('<br />'));
			assert.ok(!result.markup.includes('dropped'));
			assert.equal(result.has_unconfigured_tags, false);
		});

		test('renders configured component with formatted children', () => {
			const result = convert('<Alert>**bold** note</Alert>', { Alert: '#lib/Alert.svelte' });
			assert.ok(result.markup.includes('<strong>bold</strong>'));
			assert.ok(result.markup.includes('<Alert>'));
		});

		test('renders configured element with formatted children', () => {
			const result = convert('<aside>**bold** note</aside>', {}, { aside: true });
			assert.ok(result.markup.includes('<strong>bold</strong>'));
			assert.ok(result.markup.includes('<aside>'));
		});
	});

	describe('import tracking', () => {
		test('adds configured inline-code import for Code nodes', () => {
			const result = convert('`some_fn`', {}, {}, DOCS_RENDERER_IMPORTS);
			assert_import(result, 'DocsLink', '@fuzdev/fuz_ui/DocsLink.svelte', 'default');
		});

		test('adds configured codeblock import for Codeblock nodes', () => {
			const result = convert('```ts\ncode\n```', {}, {}, DOCS_RENDERER_IMPORTS);
			assert_import(result, 'Code', '@fuzdev/fuz_code/Code.svelte', 'default');
		});

		test('no import for inline code or codeblock by default', () => {
			assert.equal(convert('`fn`').imports.size, 0);
			assert.equal(convert('```ts\ncode\n```').imports.size, 0);
		});

		test('adds resolve for internal links', () => {
			const result = convert('[docs](/docs/foo)');
			assert_import(result, 'resolve', '$app/paths', 'named');
		});

		test('does not add resolve for fragment links', () => {
			const result = convert('[section](#foo)');
			assert.ok(!result.imports.has('resolve'));
		});

		test('does not add resolve for query links', () => {
			const result = convert('[tab](?tab=1)');
			assert.ok(!result.imports.has('resolve'));
		});

		test('does not add resolve for external links', () => {
			const result = convert('[link](https://fuz.dev)');
			assert.ok(!result.imports.has('resolve'));
		});

		test('adds configured component imports', () => {
			const result = convert('<Alert>warning</Alert>', { Alert: '#lib/Alert.svelte' });
			assert_import(result, 'Alert', '#lib/Alert.svelte', 'default');
		});

		test('collects multiple imports', () => {
			const result = convert(
				'`fn` and [link](/path) and <Alert>hi</Alert>',
				{ Alert: '#lib/Alert.svelte' },
				{},
				DOCS_RENDERER_IMPORTS
			);
			assert.ok(result.imports.has('DocsLink'));
			assert.ok(result.imports.has('resolve'));
			assert.ok(result.imports.has('Alert'));
		});

		test('no imports for plain text', () => {
			const result = convert('just text');
			assert.equal(result.imports.size, 0);
		});
	});

	describe('relative path links', () => {
		test('renders relative path without base as raw href', () => {
			const result = convert('see ./docs/api');
			assert.ok(result.markup.includes("href={'./docs/api'}"));
			assert.ok(!result.imports.has('resolve'));
		});

		test('renders parent-relative path without base as raw href', () => {
			const result = convert('see ../shared/utils');
			assert.ok(result.markup.includes("href={'../shared/utils'}"));
			assert.ok(!result.imports.has('resolve'));
		});

		test('resolves relative path with base and adds resolve import', () => {
			const nodes = mdz_parse('see ./bar');
			const result = mdz_to_svelte(nodes, {
				components: {},
				elements: {},
				base: '/docs/foo/'
			});
			assert.ok(result.markup.includes("href={resolve('docs/foo/bar')}"));
			assert_import(result, 'resolve', '$app/paths', 'named');
		});

		test('resolves parent-relative path with base', () => {
			const nodes = mdz_parse('see ../foo');
			const result = mdz_to_svelte(nodes, {
				components: {},
				elements: {},
				base: '/docs/foo/'
			});
			assert.ok(result.markup.includes("href={resolve('docs/foo')}"));
			assert_import(result, 'resolve', '$app/paths', 'named');
		});

		test('base without trailing slash resolves correctly', () => {
			const nodes = mdz_parse('see ./bar');
			const result = mdz_to_svelte(nodes, { components: {}, elements: {}, base: '/docs/foo' });
			assert.ok(result.markup.includes("href={resolve('docs/foo/bar')}"));
		});

		test('base does not affect absolute paths', () => {
			const nodes = mdz_parse('see [api](/docs/api)');
			const result = mdz_to_svelte(nodes, {
				components: {},
				elements: {},
				base: '/docs/foo/'
			});
			assert.ok(result.markup.includes("href={resolve('docs/api')}"));
		});

		test('base does not affect fragment links', () => {
			const nodes = mdz_parse('[section](#foo)');
			const result = mdz_to_svelte(nodes, {
				components: {},
				elements: {},
				base: '/docs/foo/'
			});
			assert.ok(result.markup.includes("href={'#foo'}"));
			assert.ok(!result.imports.has('resolve'));
		});

		test('base does not affect external links', () => {
			const nodes = mdz_parse('https://fuz.dev');
			const result = mdz_to_svelte(nodes, {
				components: {},
				elements: {},
				base: '/docs/foo/'
			});
			assert.ok(result.markup.includes("href={'https://fuz.dev'}"));
			assert.ok(result.markup.includes('target="_blank"'));
		});

		test('markdown-syntax relative link resolves with base', () => {
			const nodes = mdz_parse('[bar](./bar)');
			const result = mdz_to_svelte(nodes, {
				components: {},
				elements: {},
				base: '/docs/foo/'
			});
			assert.ok(result.markup.includes("href={resolve('docs/foo/bar')}"));
			assert.ok(result.markup.includes('>bar</a>'));
		});

		test('markdown-syntax relative link without base uses raw href', () => {
			const result = convert('[bar](./bar)');
			assert.ok(result.markup.includes("href={'./bar'}"));
			assert.ok(!result.imports.has('resolve'));
		});

		test('markdown-syntax parent-relative link resolves with base', () => {
			const nodes = mdz_parse('[up](../baz)');
			const result = mdz_to_svelte(nodes, {
				components: {},
				elements: {},
				base: '/docs/foo/'
			});
			assert.ok(result.markup.includes("href={resolve('docs/baz')}"));
		});

		test('multiple relative links in same content resolve independently', () => {
			const nodes = mdz_parse('see ./bar and ../baz');
			const result = mdz_to_svelte(nodes, {
				components: {},
				elements: {},
				base: '/docs/foo/'
			});
			assert.ok(result.markup.includes("href={resolve('docs/foo/bar')}"));
			assert.ok(result.markup.includes("href={resolve('docs/baz')}"));
		});
	});

	describe('edge cases', () => {
		test('handles empty node array', () => {
			const result = mdz_to_svelte([], { components: {}, elements: {} });
			assert.equal(result.markup, '');
			assert.equal(result.imports.size, 0);
			assert.equal(result.has_unconfigured_tags, false);
		});

		test('handles deeply nested formatting', () => {
			const result = convert('**bold _italic `code` italic_ bold**');
			assert.ok(result.markup.includes('<strong>'));
			assert.ok(result.markup.includes('<em>'));
			assert.ok(result.markup.includes('<code>code</code>'));
		});

		test('handles content with all special characters', () => {
			const result = convert('{}<>&');
			assert.ok(result.markup.includes("{'{'}"));
			assert.ok(result.markup.includes("{'}'}"));
			assert.ok(result.markup.includes('&lt;'));
			assert.ok(result.markup.includes('&amp;'));
		});

		test('handles single component without paragraph wrapper', () => {
			// mdz parser wraps single components directly (MDX convention)
			const result = convert('<Alert>text</Alert>', { Alert: '#lib/Alert.svelte' });
			// Should NOT be wrapped in <p>
			assert.ok(!result.markup.includes('<p>'));
			assert.equal(result.markup, '<Alert>text</Alert>');
		});

		test('handles empty content string', () => {
			const result = convert('');
			assert.equal(result.markup, '');
		});

		test('handles mixed content with unconfigured tag', () => {
			// If any tag is unconfigured, has_unconfigured_tags is set
			const result = convert('text\n\n<Unknown>hi</Unknown>');
			assert.equal(result.has_unconfigured_tags, true);
		});

		test('renders configured content alongside unconfigured tags', () => {
			const result = convert('hello\n\n<Unknown>hi</Unknown>');
			assert.equal(result.has_unconfigured_tags, true);
			// configured text still renders
			assert.ok(result.markup.includes('<p>hello</p>'));
			// unconfigured tag produces empty output
			assert.ok(!result.markup.includes('Unknown'));
		});
	});

	describe('tag attributes', () => {
		test('emits an allowed element attribute as a JS-expression', () => {
			const result = convert('<aside class="box">hi</aside>', {}, { aside: true });
			assert.equal(result.markup, `<aside class={'box'}>hi</aside>`);
		});

		test('drops a disallowed element attribute', () => {
			const result = convert('<aside class="box" onclick="x()">hi</aside>', {}, { aside: true });
			assert.equal(result.markup, `<aside class={'box'}>hi</aside>`);
			assert.notInclude(result.markup, 'onclick');
		});

		test('emits a bare boolean element attribute as `{true}`', () => {
			// not bare — Svelte compiles a bare attribute to `aria-hidden=""`, which
			// ARIA reads as unset, while the runtime spread renders `"true"`
			const result = convert('<aside aria-hidden>hi</aside>', {}, { aside: true });
			assert.equal(result.markup, `<aside aria-hidden={true}>hi</aside>`);
		});

		test('passes registered props through (string + bare boolean)', () => {
			const result = convert('<Alert status="error" dismissible>hi</Alert>', {
				Alert: { path: '#lib/Alert.svelte', props: ['status', 'dismissible'] }
			});
			assert.equal(result.markup, `<Alert status={'error'} dismissible={true}>hi</Alert>`);
			assert_import(result, 'Alert', '#lib/Alert.svelte', 'default');
		});

		test('a bare import path receives no attributes', () => {
			const result = convert('<Alert status="error">hi</Alert>', { Alert: '#lib/Alert.svelte' });
			assert.equal(result.markup, '<Alert>hi</Alert>');
			assert_import(result, 'Alert', '#lib/Alert.svelte', 'default');
		});

		test('drops attributes outside the registered props', () => {
			const result = convert('<Alert status="error" style="x">hi</Alert>', {
				Alert: { path: '#lib/Alert.svelte', props: ['status'] }
			});
			assert.equal(result.markup, `<Alert status={'error'}>hi</Alert>`);
		});

		test('escapes a string value through escape_js_string', () => {
			// a value with a single-quote and a backslash must be escaped for the
			// single-quoted JS-expression attribute (not emitted verbatim)
			const value = "a'b\\c";
			const result = convert(`<Alert label="${value}">hi</Alert>`, {
				Alert: { path: '#lib/Alert.svelte', props: 'all' }
			});
			assert.equal(result.markup, `<Alert label={'${escape_js_string(value)}'}>hi</Alert>`);
			// the raw quote/backslash never appear unescaped in the output
			assert.include(result.markup, escape_js_string(value));
		});
	});
});

describe('import names', () => {
	const codeblock = '```ts\na\n```';

	test('gives components with one filename their own names', () => {
		const result = convert(
			`<Code>a</Code>\n\n\`b\`\n\n${codeblock}`,
			{ Code: './a/Code.svelte' },
			{},
			{
				code_component_import: './b/Code.svelte',
				codeblock_component_import: './c/Code.svelte'
			}
		);
		assert_import(result, 'Code', './a/Code.svelte', 'default');
		assert_import(result, 'Code_2', './b/Code.svelte', 'default');
		assert_import(result, 'Code_3', './c/Code.svelte', 'default');
		assert.include(result.markup, '<Code>a</Code>');
		assert.include(result.markup, "<Code_2 reference={'b'} />");
		assert.include(result.markup, "<Code_3 lang={'ts'} content={'a'} />");
	});

	test('makes a filename a component name', () => {
		for (const [filename, name] of [
			['code', 'Code'],
			['docs-link', 'DocsLink'],
			['docs_link', 'Docs_link'],
			['a.b', 'AB'],
			['404', 'C404'],
			['_code', 'C_code'],
			['DocsLink', 'DocsLink'],
			['Docs_Link2', 'Docs_Link2']
		] as const) {
			const path = `#lib/${filename}.svelte`;
			const result = convert(
				`\`b\`\n\n${codeblock}`,
				{},
				{},
				{ code_component_import: path, codeblock_component_import: path }
			);
			assert.deepEqual([...result.imports], [[name, { path, kind: 'default' }]]);
			assert.include(result.markup, `<${name} reference={'b'} />`);
			assert.include(result.markup, `<${name} lang={'ts'} content={'a'} />`);
		}
	});

	test('names an import the same whichever tags the content has', () => {
		const result = convert(
			codeblock,
			{},
			{},
			{
				code_component_import: './b/Code.svelte',
				codeblock_component_import: './c/Code.svelte'
			}
		);
		assert.deepEqual([...result.imports.keys()], ['Code_2']);
	});

	test('shares the name of one path', () => {
		const result = convert(
			`<Code>a</Code>\n\n${codeblock}`,
			{ Code: { path: './a/Code.svelte' } },
			{},
			{ codeblock_component_import: './a/Code.svelte' }
		);
		assert.deepEqual([...result.imports.keys()], ['Code']);
	});
});
