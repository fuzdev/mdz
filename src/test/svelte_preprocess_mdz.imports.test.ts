import { test, assert, describe } from 'vitest';
import { compile } from 'svelte/compiler';

import {
	run_preprocess,
	DEFAULT_TEST_OPTIONS
} from './fixtures/svelte_preprocess_mdz/svelte_preprocess_mdz_test_helpers.ts';

describe('import addition', () => {
	test('adds DocsLink import for inline code', async () => {
		const input = `<script lang="ts">
	import Mdz from '@fuzdev/mdz/Mdz.svelte';
</script>

<Mdz content="\`some_fn\`" />`;

		const result = await run_preprocess(input);
		assert.ok(
			result.includes("import DocsLink from '@fuzdev/fuz_ui/DocsLink.svelte'"),
			'should add DocsLink import'
		);
	});

	test('adds Code import for codeblocks', async () => {
		const input =
			'<script lang="ts">\n\timport Mdz from \'@fuzdev/mdz/Mdz.svelte\';\n</script>\n\n<Mdz content={`\\`\\`\\`ts\nconst x = 1;\n\\`\\`\\``} />';

		const result = await run_preprocess(input);
		assert.ok(
			result.includes("import Code from '@fuzdev/fuz_code/Code.svelte'"),
			'should add Code import'
		);
	});

	test('adds resolve import for internal links', async () => {
		const input = `<script lang="ts">
	import Mdz from '@fuzdev/mdz/Mdz.svelte';
</script>

<Mdz content="[docs](/docs/foo)" />`;

		const result = await run_preprocess(input);
		assert.ok(result.includes("import {resolve} from '$app/paths'"), 'should add resolve import');
		assert.ok(result.includes("resolve('docs/foo')"), 'should use resolve for internal link');
	});

	test('does not add resolve import for fragment links', async () => {
		const input = `<script lang="ts">
	import Mdz from '@fuzdev/mdz/Mdz.svelte';
</script>

<Mdz content="[section](#foo)" />`;

		const result = await run_preprocess(input);
		assert.ok(result.includes("href={'#foo'}"), 'should use fragment href directly');
		assert.ok(!result.includes('resolve'), 'should not import resolve for fragment links');
	});

	test('adds component import from config', async () => {
		const input = `<script lang="ts">
	import Mdz from '@fuzdev/mdz/Mdz.svelte';
</script>

<Mdz content="<Alert>warning</Alert>" />`;

		const result = await run_preprocess(input);
		assert.ok(result.includes("import Alert from '#lib/Alert.svelte'"), 'should add Alert import');
	});
});

describe('import deduplication', () => {
	test('does not duplicate existing imports', async () => {
		const input = `<script lang="ts">
	import Mdz from '@fuzdev/mdz/Mdz.svelte';
	import DocsLink from '@fuzdev/fuz_ui/DocsLink.svelte';
</script>

<Mdz content="\`some_fn\`" />`;

		const result = await run_preprocess(input);
		const matches = result.match(/import DocsLink/g);
		assert.equal(matches?.length, 1, 'should not duplicate DocsLink import');
	});

	test('merges imports across multiple transformations', async () => {
		const input = `<script lang="ts">
	import Mdz from '@fuzdev/mdz/Mdz.svelte';
</script>

<Mdz content="\`fn_a\`" />
<Mdz content="\`fn_b\`" />`;

		const result = await run_preprocess(input);
		const matches = result.match(/import DocsLink/g);
		assert.equal(matches?.length, 1, 'should add DocsLink only once');
	});

	test('skips silently on name collision from different source', async () => {
		const input = `<script lang="ts">
	import Mdz from '@fuzdev/mdz/Mdz.svelte';
	import DocsLink from './local/DocsLink.svelte';
</script>

<Mdz content="\`some_fn\`" />`;

		const result = await run_preprocess(input);
		// DocsLink already imported from a different source — preprocessor should not add a duplicate
		const matches = result.match(/import DocsLink/g);
		assert.equal(matches?.length, 1, 'should not add conflicting DocsLink import');
		// The existing import from the different source should be preserved
		assert.ok(
			result.includes("import DocsLink from './local/DocsLink.svelte'"),
			'should keep existing DocsLink import'
		);
	});
});

describe('import name clashes', () => {
	const MDZ_IMPORT = "import Mdz from '@fuzdev/mdz/Mdz.svelte';";

	const PRECOMPILED_IMPORT = "import MdzPrecompiled from '#lib/MdzPrecompiled.svelte';";

	/** Asserts that `resolve` and `MdzPrecompiled` are each imported once, and `Mdz` isn't. */
	const assert_resolve_added = (result: string): void => {
		assert.include(result, "href={resolve('b')}");
		assert.equal(result.split("import {resolve} from '$app/paths';").length, 2);
		assert.equal(result.split(PRECOMPILED_IMPORT).length, 2);
		assert.notInclude(result, MDZ_IMPORT);
		compile(result, { generate: 'server' });
	};

	/** Asserts that the file is left for the runtime. */
	const assert_unchanged = async (input: string): Promise<void> => {
		assert.equal(await run_preprocess(input), input);
	};

	test('leaves the usage when the name is imported from another path', async () => {
		await assert_unchanged(`<script lang="ts">
	${MDZ_IMPORT}
	import Alert from './Alert.svelte';
</script>

<Mdz content="<Alert>a</Alert>" />`);
	});

	test('leaves the usage when the path is imported as something else', async () => {
		for (const line of [
			"import type Alert from '#lib/Alert.svelte';",
			"import {Alert} from '#lib/Alert.svelte';",
			"import * as Alert from '#lib/Alert.svelte';"
		]) {
			await assert_unchanged(`<script lang="ts">
	${MDZ_IMPORT}
	${line}
</script>

<Mdz content="<Alert>a</Alert>" />`);
		}
	});

	test('leaves the usage when a script declares the name', async () => {
		for (const line of [
			"const resolve = () => 'a';",
			"const {a: resolve} = {a: 'a'};",
			'function resolve() {}'
		]) {
			await assert_unchanged(`<script lang="ts">
	${MDZ_IMPORT}
	${line}
</script>

<Mdz content="[a](/b)" />`);
		}
		await assert_unchanged(`<script module lang="ts">
	export const resolve = () => 'a';
</script>

<script lang="ts">
	${MDZ_IMPORT}
</script>

<Mdz content="[a](/b)" />`);
	});

	test('leaves the usage when the template declares the name', async () => {
		await assert_unchanged(`<script lang="ts">
	${MDZ_IMPORT}
</script>

{#snippet a(resolve: string)}
	<Mdz content="[a](/b)" />{resolve}
{/snippet}`);
	});

	test('leaves the usage when an `{#each}` index or `let:` directive has the name', async () => {
		await assert_unchanged(`<script lang="ts">
	${MDZ_IMPORT}
</script>

{#each [1] as _, resolve}
	<Mdz content="[a](/b)" />
{/each}`);
		await assert_unchanged(`<script lang="ts">
	${MDZ_IMPORT}
	import X from './X.svelte';
</script>

<X let:resolve><Mdz content="[a](/b)" /></X>`);
	});

	test('compiles when a `let:` directive renames the name', async () => {
		const result = await run_preprocess(`<script lang="ts">
	${MDZ_IMPORT}
	import X from './X.svelte';
</script>

<X let:resolve={a}><Mdz content="[a](/b)" />{a}</X>`);
		assert.include(result, "import {resolve} from '$app/paths';");
	});

	test('leaves the usage when a legacy `$:` declares the name', async () => {
		for (const line of ['$: resolve = a;', '$: ({ resolve } = a);']) {
			await assert_unchanged(`<script>
	${MDZ_IMPORT}
	export let a;
	${line}
</script>

<Mdz content="[a](/b)" />`);
		}
	});

	test('leaves only the usage that clashes', async () => {
		const result = await run_preprocess(`<script lang="ts">
	${MDZ_IMPORT}
	import Alert from './Alert.svelte';
</script>

<Mdz content="<Alert>a</Alert>" />
<Mdz content={b ? '<Alert>a</Alert>' : 'c'} />
<Mdz content="**d**" />`);
		assert.include(result, MDZ_IMPORT);
		assert.include(result, '<Mdz content="<Alert>a</Alert>" />');
		assert.include(result, "<Mdz content={b ? '<Alert>a</Alert>' : 'c'} />");
		assert.include(result, '<MdzPrecompiled><p><strong>d</strong></p></MdzPrecompiled>');
	});

	test('compiles when a function in the script has its own variable of the name', async () => {
		const result = await run_preprocess(`<script lang="ts">
	${MDZ_IMPORT}
	const a = new Promise((resolve) => resolve(1));
</script>

<Mdz content="[a](/b)" />`);
		assert.include(result, "import {resolve} from '$app/paths';");
		assert.include(result, "href={resolve('b')}");
	});

	test('reuses an import in the module script', async () => {
		const module_script = `<script module lang="ts">
	import {resolve} from '$app/paths';
	export const a = resolve('/');
</script>`;
		for (const input of [
			`${module_script}

<script lang="ts">
	${MDZ_IMPORT}
</script>

<Mdz content="[a](/b)" />`,
			`${module_script.replace('\n', `\n\t${MDZ_IMPORT}\n`)}

<Mdz content="[a](/b)" />`
		]) {
			const result = await run_preprocess(input);
			assert.include(result, "href={resolve('b')}");
			assert.equal(result.match(/import \{resolve\}/g)?.length, 1);
			compile(result, { generate: 'server' });
		}
	});

	test('adds an import when `MdzPrecompiled` is in the module script', async () => {
		const result = await run_preprocess(`<script module lang="ts">
	${PRECOMPILED_IMPORT}
</script>

<script lang="ts">
	${MDZ_IMPORT}
</script>

<Mdz content="[a](/b)" />`);
		assert_resolve_added(result);
	});

	test('adds an import when `MdzPrecompiled` is in the instance script', async () => {
		const result = await run_preprocess(`<script lang="ts">
	${PRECOMPILED_IMPORT}
	${MDZ_IMPORT}
</script>

<Mdz content="[a](/b)" />`);
		assert_resolve_added(result);
	});

	test('adds an import when two `Mdz` imports are removed', async () => {
		const result = await run_preprocess(`<script lang="ts">
	${MDZ_IMPORT}
	import {default as Markdown} from '@fuzdev/mdz/Mdz.svelte';
</script>

<Mdz content="[a](/b)" />
<Markdown content="c" />`);
		assert_resolve_added(result);
		assert.notInclude(result, 'Markdown');
	});

	test('adds an import when one declaration has two `Mdz` names', async () => {
		const result = await run_preprocess(`<script lang="ts">
	import Mdz, {default as Markdown} from '@fuzdev/mdz/Mdz.svelte';
</script>

<Mdz content="[a](/b)" />
<Markdown content="c" />`);
		assert_resolve_added(result);
	});

	test('adds no script when the module script has every import', async () => {
		const result = await run_preprocess(`<script module lang="ts">
	${MDZ_IMPORT}
	${PRECOMPILED_IMPORT}
	import {resolve} from '$app/paths';
</script>

<Mdz content="[a](/b)" />`);
		assert.include(result, "href={resolve('b')}");
		assert.equal(result.match(/<script/g)?.length, 1);
		compile(result, { generate: 'server' });
	});

	test('keeps an `Mdz` import that the compiled content uses', async () => {
		const input = `<script lang="ts">
	${MDZ_IMPORT}
</script>

<Mdz content="<Mdz>a</Mdz>" />`;
		const result = await run_preprocess(input, {
			...DEFAULT_TEST_OPTIONS,
			components: { Mdz: '@fuzdev/mdz/Mdz.svelte' }
		});
		assert.include(result, '<MdzPrecompiled><Mdz>a</Mdz></MdzPrecompiled>');
		assert.include(result, MDZ_IMPORT);
	});
});

describe('script handling', () => {
	test('handles module-only script by adding instance script', async () => {
		const input = `<script module>
	import Mdz from '@fuzdev/mdz/Mdz.svelte';
</script>

<Mdz content="\`some_fn\`" />`;

		const result = await run_preprocess(input);
		assert.ok(result.includes("<DocsLink reference={'some_fn'} />"), 'should render DocsLink');
		assert.ok(result.includes('import DocsLink'), 'should add DocsLink import');
		assert.ok(result.includes('<script lang="ts">'), 'should create instance script');
	});

	test('module-only: instance script appears after module script', async () => {
		const input = `<script module>
	import Mdz from '@fuzdev/mdz/Mdz.svelte';
</script>

<Mdz content="\`some_fn\`" />`;

		const result = await run_preprocess(input);
		const module_pos = result.indexOf('<script module>');
		const instance_pos = result.indexOf('<script lang="ts">');
		assert.ok(instance_pos > module_pos, 'instance script should come after module script');
	});

	test('bail out when file has no Mdz import string', async () => {
		// This tests the quick bail-out path — file doesn't even mention
		// the import source string, so no AST parsing happens.
		const input = `<Mdz content="**bold**" />`;
		const result = await run_preprocess(input);
		assert.equal(result, input, 'should be unchanged without Mdz import source');
	});
});

describe('import resolution', () => {
	test('handles renamed import', async () => {
		const input = `<script lang="ts">
	import Markdown from '@fuzdev/mdz/Mdz.svelte';
</script>

<Markdown content="**bold**" />`;

		const result = await run_preprocess(input);
		assert.ok(result.includes('<strong>bold</strong>'), 'should transform renamed Mdz');
	});

	test('handles import in module script block', async () => {
		const input = `<script module>
	import Mdz from '@fuzdev/mdz/Mdz.svelte';
</script>

<Mdz content="**bold**" />`;

		const result = await run_preprocess(input);
		assert.ok(result.includes('<strong>bold</strong>'), 'should transform');
	});

	test('respects custom mdz_component_imports', async () => {
		const input = `<script lang="ts">
	import Mdz from '#lib/Mdz.svelte';
</script>

<Mdz content="**bold**" />`;

		const result = await run_preprocess(input, {
			...DEFAULT_TEST_OPTIONS,
			mdz_component_imports: ['#lib/Mdz.svelte']
		});
		assert.ok(result.includes('<strong>bold</strong>'), 'should transform with custom import');
	});

	test('handles multiple Mdz aliases in same file', async () => {
		const input = `<script lang="ts">
	import Mdz from '@fuzdev/mdz/Mdz.svelte';
	import {default as Markdown} from '@fuzdev/mdz/Mdz.svelte';
</script>

<Mdz content="**bold**" />
<Markdown content="_italic_" />`;

		const result = await run_preprocess(input);
		assert.ok(result.includes('<strong>bold</strong>'), 'should transform Mdz');
		assert.ok(result.includes('<em>italic</em>'), 'should transform Markdown alias');
	});
});

describe('import removal', () => {
	test('removes Mdz import when all usages transformed', async () => {
		const input = `<script lang="ts">
	import Mdz from '@fuzdev/mdz/Mdz.svelte';
</script>

<Mdz content="**bold**" />`;

		const result = await run_preprocess(input);
		assert.ok(!result.includes('import Mdz from'), 'should remove Mdz import');
		assert.ok(result.includes('import MdzPrecompiled from'), 'should add MdzPrecompiled import');
		assert.ok(result.includes('<MdzPrecompiled>'), 'should use MdzPrecompiled tag');
	});

	test('keeps Mdz import when mixed static and dynamic usages', async () => {
		const input = `<script lang="ts">
	import Mdz from '@fuzdev/mdz/Mdz.svelte';
	let dynamic = $state('text');
</script>

<Mdz content="**bold**" />
<Mdz content={dynamic} />`;

		const result = await run_preprocess(input);
		assert.ok(result.includes('import Mdz from'), 'should keep Mdz import for dynamic usage');
		assert.ok(result.includes('import MdzPrecompiled from'), 'should add MdzPrecompiled import');
	});

	test('keeps Mdz import when referenced in script', async () => {
		const input = `<script lang="ts">
	import Mdz from '@fuzdev/mdz/Mdz.svelte';
	const X = Mdz;
</script>

<Mdz content="**bold**" />`;

		const result = await run_preprocess(input);
		assert.ok(result.includes('import Mdz from'), 'should keep Mdz import for script reference');
	});

	test('keeps Mdz import when referenced in template expression', async () => {
		const input = `<script lang="ts">
	import Mdz from '@fuzdev/mdz/Mdz.svelte';
	import Foo from './Foo.svelte';
</script>

<Mdz content="**bold**" />
<Foo comp={Mdz} />`;

		const result = await run_preprocess(input);
		assert.ok(result.includes('import Mdz from'), 'should keep Mdz import for template expression');
	});

	test('bails on entire file when MdzPrecompiled name is already imported', async () => {
		const input = `<script lang="ts">
	import Mdz from '@fuzdev/mdz/Mdz.svelte';
	import MdzPrecompiled from './other/MdzPrecompiled.svelte';
</script>

<Mdz content="**bold**" />`;

		const result = await run_preprocess(input);
		assert.equal(result, input, 'should bail when MdzPrecompiled name collides');
	});

	test('removes multiple Mdz aliases when all transformed', async () => {
		const input = `<script lang="ts">
	import Mdz from '@fuzdev/mdz/Mdz.svelte';
	import {default as Markdown} from '@fuzdev/mdz/Mdz.svelte';
</script>

<Mdz content="**bold**" />
<Markdown content="_italic_" />`;

		const result = await run_preprocess(input);
		assert.ok(!result.includes('import Mdz from'), 'should remove Mdz import');
		assert.ok(!result.includes('import {default as Markdown}'), 'should remove Markdown import');
		assert.ok(result.includes('import MdzPrecompiled from'), 'should add MdzPrecompiled import');
	});

	test('removes only fully transformed alias when partial', async () => {
		const input = `<script lang="ts">
	import Mdz from '@fuzdev/mdz/Mdz.svelte';
	import {default as Markdown} from '@fuzdev/mdz/Mdz.svelte';
	let dynamic = $state('text');
</script>

<Mdz content="**bold**" />
<Markdown content={dynamic} />`;

		const result = await run_preprocess(input);
		assert.ok(!result.includes('import Mdz from'), 'should remove Mdz (all transformed)');
		assert.ok(
			result.includes('import {default as Markdown}'),
			'should keep Markdown (has dynamic)'
		);
	});

	test('output uses MdzPrecompiled regardless of original import name', async () => {
		const input = `<script lang="ts">
	import Markdown from '@fuzdev/mdz/Mdz.svelte';
</script>

<Markdown content="**bold**" />`;

		const result = await run_preprocess(input);
		assert.ok(result.includes('<MdzPrecompiled>'), 'should use MdzPrecompiled not Markdown');
		assert.ok(!result.includes('<Markdown>'), 'should not use original alias');
	});

	test('removes import cleanly without extra whitespace', async () => {
		const input = `<script lang="ts">
	import Wrapper from './Wrapper.svelte';
	import Mdz from '@fuzdev/mdz/Mdz.svelte';
	import Other from './Other.svelte';
</script>

<Mdz content="**bold**" />`;

		const result = await run_preprocess(input);
		assert.ok(!result.includes('\n\n\n'), 'should not leave extra whitespace');
		assert.ok(result.includes('import Wrapper'), 'should keep Wrapper import');
		assert.ok(result.includes('import Other'), 'should keep Other import');
	});

	test('partially removes Mdz from multi-specifier import when all usages transformed', async () => {
		const input = `<script lang="ts">
	import Mdz, {something} from '@fuzdev/mdz/Mdz.svelte';
</script>

<Mdz content="**bold**" />`;

		const result = await run_preprocess(input);
		assert.ok(!result.includes('import Mdz,'), 'should remove Mdz default specifier');
		assert.ok(
			result.includes("import {something} from '@fuzdev/mdz/Mdz.svelte'"),
			'should keep remaining specifier'
		);
		assert.ok(result.includes('import MdzPrecompiled from'), 'should add MdzPrecompiled import');
	});

	test('removes default from import Mdz, {MdzNode}', async () => {
		const input = `<script lang="ts">
	import Mdz, {MdzNode} from '@fuzdev/mdz/Mdz.svelte';
</script>

<Mdz content="**bold**" />`;

		const result = await run_preprocess(input);
		assert.ok(
			result.includes("import {MdzNode} from '@fuzdev/mdz/Mdz.svelte'"),
			'should keep named import'
		);
		assert.ok(!result.includes('import Mdz,'), 'should remove default import');
	});

	test('removes named from import {default as Mdz, MdzNode}', async () => {
		const input = `<script lang="ts">
	import {default as Mdz, MdzNode} from '@fuzdev/mdz/Mdz.svelte';
</script>

<Mdz content="**bold**" />`;

		const result = await run_preprocess(input);
		assert.ok(
			result.includes("import {MdzNode} from '@fuzdev/mdz/Mdz.svelte'"),
			'should keep MdzNode import'
		);
		assert.ok(!result.includes('default as Mdz'), 'should remove Mdz alias');
	});

	test('partial removal bundles additional imports via carrier', async () => {
		const input = `<script lang="ts">
	import Mdz, {something} from '@fuzdev/mdz/Mdz.svelte';
</script>

<Mdz content="\`some_fn\`" />`;

		const result = await run_preprocess(input);
		assert.ok(
			result.includes("import {something} from '@fuzdev/mdz/Mdz.svelte'"),
			'should keep remaining specifier'
		);
		assert.ok(result.includes('import MdzPrecompiled from'), 'should add MdzPrecompiled import');
		assert.ok(
			result.includes("import DocsLink from '@fuzdev/fuz_ui/DocsLink.svelte'"),
			'should add DocsLink import via carrier'
		);
	});

	test('partial removal works when not the last import', async () => {
		const input = `<script lang="ts">
	import Mdz, {something} from '@fuzdev/mdz/Mdz.svelte';
	import Other from 'other-pkg';
</script>

<Mdz content="**bold**" />`;

		const result = await run_preprocess(input);
		assert.ok(
			result.includes("import {something} from '@fuzdev/mdz/Mdz.svelte'"),
			'should keep remaining specifier'
		);
		assert.ok(result.includes('import Other'), 'should keep Other import');
		assert.ok(result.includes('import MdzPrecompiled from'), 'should add MdzPrecompiled import');
	});

	test('removes Mdz import from module script when all transformed', async () => {
		const input = `<script module>
	import Mdz from '@fuzdev/mdz/Mdz.svelte';
</script>

<Mdz content="**bold**" />`;

		const result = await run_preprocess(input);
		assert.ok(!result.includes('import Mdz from'), 'should remove Mdz import from module script');
		assert.ok(result.includes('import MdzPrecompiled from'), 'should add MdzPrecompiled import');
	});

	test('removes Mdz import when only usage is a transformed ternary', async () => {
		const input = `<script lang="ts">
	import Mdz from '@fuzdev/mdz/Mdz.svelte';
	let show = $state(true);
</script>

<Mdz content={show ? '**a**' : '**b**'} />`;

		const result = await run_preprocess(input);
		assert.ok(!result.includes('import Mdz from'), 'should remove Mdz import');
		assert.ok(result.includes('import MdzPrecompiled from'), 'should add MdzPrecompiled import');
	});

	test('keeps Mdz import when ternary coexists with dynamic usage', async () => {
		const input = `<script lang="ts">
	import Mdz from '@fuzdev/mdz/Mdz.svelte';
	let show = $state(true);
	let dynamic = $state('text');
</script>

<Mdz content={show ? '**a**' : '**b**'} />
<Mdz content={dynamic} />`;

		const result = await run_preprocess(input);
		assert.ok(result.includes('import Mdz from'), 'should keep Mdz import for dynamic usage');
		assert.ok(result.includes('import MdzPrecompiled from'), 'should add MdzPrecompiled import');
		assert.ok(result.includes('{#if show}'), 'should transform ternary');
	});

	test('merges imports from both ternary branches', async () => {
		const input = `<script lang="ts">
	import Mdz from '@fuzdev/mdz/Mdz.svelte';
	let show = $state(true);
</script>

<Mdz content={show ? '\`fn_a\`' : '[link](/docs)'} />`;

		const result = await run_preprocess(input);
		assert.ok(
			result.includes("import DocsLink from '@fuzdev/fuz_ui/DocsLink.svelte'"),
			'should add DocsLink import from consequent branch'
		);
		assert.ok(
			result.includes("import {resolve} from '$app/paths'"),
			'should add resolve import from alternate branch'
		);
	});
});
