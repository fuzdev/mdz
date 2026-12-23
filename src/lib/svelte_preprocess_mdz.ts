/**
 * Svelte preprocessor that compiles static `Mdz` content to Svelte markup at build time, so it
 * isn't parsed at runtime.
 *
 * An `Mdz` is replaced with an `MdzPrecompiled` when its `content` resolves to a string at build
 * time, such as through a top-level `const`. A ternary of up to ten results, all resolving,
 * compiles to `{#if}` blocks. A result can itself be a ternary only in the else position. Any other
 * usage is left as it is, for the runtime, and so is one with a spread attribute, a dynamic `base`
 * or `inline`, `source_offsets` set to anything but a literal `false`, a tag that the options don't
 * register, or markup whose imports need a name that the file uses for something else.
 *
 * These can differ from the runtime:
 *
 * - An enclosing `MdzRoot` isn't seen, so mirror its components, elements, and code renderers in
 *   the options. A relative link resolves only against a static `base` on the `Mdz` itself.
 * - Names are matched without regard to scope. A template variable that shadows a `const`, like an
 *   `{#each}` item, compiles to the `const`'s value. When the compiled markup needs an import that
 *   the file already has, a template variable of that name takes its place.
 * - A registered component that throws isn't contained (see `mdz_to_svelte.ts`).
 *
 * @module
 */

import type { ImportDeclaration, VariableDeclaration } from 'estree';
import { parse, type PreprocessorGroup, type AST } from 'svelte/compiler';
import MagicString from 'magic-string';
import { walk } from 'zimmerframe';
import { should_exclude_path } from '@fuzdev/fuz_util/path.ts';
import {
	find_attribute,
	extract_static_string,
	try_extract_conditional_chain,
	build_static_bindings,
	resolve_component_names,
	has_identifier_in_tree,
	find_import_insert_position,
	generate_import_lines,
	remove_variable_declaration,
	remove_import_declaration,
	remove_import_specifier,
	handle_preprocess_error,
	type PreprocessImportInfo,
	type ResolvedComponentImport
} from '@fuzdev/fuz_util/svelte_preprocess_helpers.ts';

import { mdz_parse } from './mdz.ts';
import { mdz_unwrap_inline } from './mdz_helpers.ts';
import { mdz_to_svelte, type MdzComponentImport, type MdzToSvelteResult } from './mdz_to_svelte.ts';

/**
 * An estree `ImportDeclaration` with the `start` and `end` that Svelte's parser adds to every
 * node, which the estree types don't declare.
 */
type PositionedImportDeclaration = ImportDeclaration & AST.BaseNode;

export interface SveltePreprocessMdzOptions {
	/**
	 * Files to leave alone: a string matches anywhere in the filename, and a `RegExp` is tested
	 * against it.
	 */
	exclude?: Array<string | RegExp>;

	/**
	 * The components usable in mdz content (see `MdzToSvelteOptions`). An `Mdz` whose content
	 * has any other is left for the runtime.
	 */
	components?: Record<string, MdzComponentImport>;

	/**
	 * The HTML elements usable in mdz content (see `MdzToSvelteOptions`). An `Mdz` whose
	 * content has any other is left for the runtime.
	 */
	elements?: Record<string, boolean>;

	/**
	 * The import sources that provide the `Mdz` component, matched exactly.
	 *
	 * @default ['@fuzdev/mdz/Mdz.svelte']
	 */
	mdz_component_imports?: Array<string>;

	/**
	 * Import path of the component that wraps the compiled markup. It receives the markup as
	 * `children`, and the attributes of the `Mdz` other than `content`, `base`, and
	 * `source_offsets`.
	 *
	 * @default '@fuzdev/mdz/MdzPrecompiled.svelte'
	 */
	compiled_component_import?: string;

	/**
	 * Import path of the component for inline code, which receives `reference`. When omitted,
	 * inline code compiles to `<code>`. Set it to `@fuzdev/fuz_ui/DocsLink.svelte` to link
	 * backticked identifiers to their API docs.
	 */
	code_component_import?: string;

	/**
	 * Import path of the component for code blocks, which receives `lang` and `content`. When
	 * omitted, they compile to `<pre><code>`. Set it to `@fuzdev/fuz_code/Code.svelte` for
	 * syntax highlighting.
	 */
	codeblock_component_import?: string;

	/**
	 * What to do when an `Mdz`'s content fails to compile: `throw` fails the build, and `log`
	 * leaves that `Mdz` for the runtime. An `Mdz` left for the runtime for any other reason, such
	 * as an unregistered tag, isn't reported. A Svelte syntax error in the file always throws.
	 *
	 * @default 'throw' when the `CI` environment variable is `'true'`, 'log' otherwise
	 */
	on_error?: 'log' | 'throw';
}

const PRECOMPILED_NAME = 'MdzPrecompiled';

/**
 * Creates a Svelte preprocessor that compiles static `Mdz` content.
 *
 * @returns a `PreprocessorGroup` for a `preprocess` option, like `sveltekit({preprocess})` in
 *   `vite.config.ts`
 */
export const svelte_preprocess_mdz = (
	options: SveltePreprocessMdzOptions = {}
): PreprocessorGroup => {
	const {
		exclude = [],
		components = {},
		elements = {},
		mdz_component_imports = ['@fuzdev/mdz/Mdz.svelte'],
		compiled_component_import = '@fuzdev/mdz/MdzPrecompiled.svelte',
		code_component_import,
		codeblock_component_import,
		on_error = process.env.CI === 'true' ? 'throw' : 'log'
	} = options;

	return {
		name: 'fuz-mdz',

		markup: ({ content, filename }) => {
			if (should_exclude_path(filename, exclude)) {
				return { code: content };
			}

			// Quick bail: does file mention any known Mdz import source?
			if (!mdz_component_imports.some((source) => content.includes(source))) {
				return { code: content };
			}

			const ast = parse(content, { filename, modern: true });

			// Resolve which local names map to the Mdz component
			const mdz_names = resolve_component_names(ast, mdz_component_imports);
			if (mdz_names.size === 0) {
				return { code: content };
			}

			// Check for MdzPrecompiled name collision
			if (has_name_clash(ast, PRECOMPILED_NAME, compiled_component_import, 'default')) {
				return { code: content };
			}

			const s = new MagicString(content);
			const bindings = build_static_bindings(ast);

			// Find and transform Mdz usages with static content
			const { transformations, total_usages, transformed_usages } = find_mdz_usages(
				ast,
				mdz_names,
				{
					ast,
					components,
					elements,
					filename,
					source: content,
					bindings,
					on_error,
					code_component_import,
					codeblock_component_import
				}
			);

			if (transformations.length === 0) {
				return { code: content };
			}

			for (const t of transformations) {
				s.overwrite(t.start, t.end, t.replacement);
			}

			// Remove dead const bindings that were consumed by transformations
			remove_dead_const_bindings(s, ast, transformations, content);

			// Determine which Mdz imports can be removed
			const removable_imports = find_removable_mdz_imports(
				ast,
				mdz_names,
				total_usages,
				transformed_usages,
				transformations
			);

			// Add required imports and remove unused Mdz imports
			manage_imports(
				s,
				ast,
				transformations,
				removable_imports,
				compiled_component_import,
				content
			);

			return {
				code: s.toString(),
				map: s.generateMap({ hires: true })
			};
		}
	};
};

interface MdzTransformation {
	start: number;
	end: number;
	replacement: string;
	required_imports: Map<string, PreprocessImportInfo>;
	/** The names of the `const` bindings that `replacement` was resolved from. */
	consumed_bindings: Set<string>;
	/** The `Mdz` node being replaced, skipped when looking for references that remain. */
	component_node: AST.Component;
}

interface FindMdzUsagesResult {
	transformations: Array<MdzTransformation>;
	/** Total template usages per `Mdz` local name. */
	total_usages: Map<string, number>;
	/** Successfully transformed usages per `Mdz` local name. */
	transformed_usages: Map<string, number>;
}

interface FindMdzUsagesContext {
	ast: AST.Root;
	components: Record<string, MdzComponentImport>;
	elements: Record<string, boolean>;
	filename: string | undefined;
	source: string;
	bindings: ReadonlyMap<string, string>;
	on_error: 'log' | 'throw';
	code_component_import: string | undefined;
	codeblock_component_import: string | undefined;
}

/**
 * Whether adding an import named `name` could clash with the file. An import already there of the
 * same export is no clash. Otherwise a top-level declaration of the name in either script is one.
 * So is any identifier of the name in the template, which could be a snippet parameter or an
 * `{#each}` item, and any declaration that `has_string_declaration` finds.
 */
const has_name_clash = (
	ast: AST.Root,
	name: string,
	path: string,
	kind: PreprocessImportInfo['kind']
): boolean => {
	const existing = resolve_component_names(ast, [path]).get(name);
	if (existing) {
		const { specifier } = existing;
		const imported =
			specifier.type === 'ImportDefaultSpecifier'
				? 'default'
				: specifier.imported.type === 'Identifier'
					? specifier.imported.name
					: specifier.imported.value;
		return imported !== (kind === 'default' ? 'default' : name);
	}
	for (const script of [ast.instance, ast.module]) {
		if (!script) continue;
		for (const node of script.content.body) {
			const declaration = node.type === 'ExportNamedDeclaration' ? node.declaration : node;
			if (has_identifier_in_tree(get_declared_ids(declaration), name)) return true;
		}
	}
	return has_identifier_in_tree(ast.fragment, name) || has_string_declaration(ast.fragment, name);
};

/**
 * Whether the template declares `name` where the AST holds it as a string and not as an identifier:
 * the index of an `{#each}`, or a `let:name` with no value.
 */
const has_string_declaration = (fragment: AST.Fragment, name: string): boolean => {
	let found = false;
	walk(fragment as any, null, {
		EachBlock(node: AST.EachBlock, ctx: { next: () => void }) {
			if (node.index === name) found = true;
			ctx.next();
		},
		LetDirective(node: AST.LetDirective) {
			if (node.expression === null && node.name === name) found = true;
		}
	});
	return found;
};

/** The identifiers and destructuring patterns that a script's top-level statement declares. */
const get_declared_ids = (
	node: AST.Script['content']['body'][number] | null | undefined
): Array<unknown> => {
	if (!node) return [];
	if (node.type === 'VariableDeclaration') return node.declarations.map((d) => d.id);
	if (node.type === 'ImportDeclaration') return node.specifiers.map((s) => s.local);
	// a legacy `$: name = value` declares `name` when nothing else does
	if (node.type === 'LabeledStatement') {
		return node.label.name === '$' &&
			node.body.type === 'ExpressionStatement' &&
			node.body.expression.type === 'AssignmentExpression'
			? [node.body.expression.left]
			: [];
	}
	// functions and classes, and TypeScript's own declarations, such as enums
	return 'id' in node ? [node.id] : [];
};

/** Collects the names of the static bindings that an attribute's value was resolved from. */
// TODO support transitive dead const removal: with `const a = 'x'; const b = a;` and
// `content={b}`, `b` is removed but `a` is not. After removing a const, re-check
// whether the identifiers in its initializer became dead too.
const collect_consumed_bindings = (
	value: AST.Attribute['value'],
	bindings: ReadonlyMap<string, string>
): Set<string> => {
	const consumed: Set<string> = new Set();
	if (value === true || Array.isArray(value)) return consumed;
	const collect_from_expr = (expr: { type: string; [key: string]: any }): void => {
		if (expr.type === 'Identifier' && bindings.has(expr.name)) {
			consumed.add(expr.name);
		} else if (expr.type === 'BinaryExpression' && expr.operator === '+') {
			collect_from_expr(expr.left);
			collect_from_expr(expr.right);
		} else if (expr.type === 'TemplateLiteral') {
			for (const e of expr.expressions) {
				collect_from_expr(e);
			}
		} else if (expr.type === 'ConditionalExpression') {
			collect_from_expr(expr.consequent);
			collect_from_expr(expr.alternate);
		}
	};
	collect_from_expr(value.expression);
	return consumed;
};

/**
 * Reads a boolean attribute, bare or given as a literal. Returns `null` when the value isn't
 * known at build time.
 */
const extract_static_boolean = (value: AST.Attribute['value']): boolean | null => {
	if (value === true) return true;
	if (Array.isArray(value)) return null;
	const { expression } = value;
	return expression.type === 'Literal' && typeof expression.value === 'boolean'
		? expression.value
		: null;
};

/**
 * Parses and renders a static mdz string. Returns `null` to leave the usage for the runtime,
 * when it fails (reported through `on_error`), has an unconfigured tag, or needs an import whose
 * name is taken.
 */
const render_static_mdz = (
	content: string,
	base: string | undefined,
	inline: boolean,
	context: FindMdzUsagesContext
): MdzToSvelteResult | null => {
	let result: MdzToSvelteResult;
	try {
		const nodes = mdz_parse(content);
		result = mdz_to_svelte(inline ? mdz_unwrap_inline(nodes) : nodes, {
			components: context.components,
			elements: context.elements,
			base,
			code_component_import: context.code_component_import,
			codeblock_component_import: context.codeblock_component_import
		});
	} catch (error) {
		handle_preprocess_error(error, '[fuz-mdz]', context.filename, context.on_error);
		return null;
	}
	if (result.has_unconfigured_tags) return null;
	for (const [name, { path, kind }] of result.imports) {
		if (has_name_clash(context.ast, name, path, kind)) return null;
	}
	return result;
};

/** Finds the `Mdz` usages in the template that can be compiled, with the replacement for each. */
const find_mdz_usages = (
	ast: AST.Root,
	mdz_names: Map<string, ResolvedComponentImport>,
	context: FindMdzUsagesContext
): FindMdzUsagesResult => {
	const transformations: Array<MdzTransformation> = [];
	const total_usages: Map<string, number> = new Map();
	const transformed_usages: Map<string, number> = new Map();

	// zimmerframe types visitors against {type: string}, requiring explicit annotations
	// on the callback parameters for Svelte-specific AST types like AST.Component
	walk(ast.fragment as any, null, {
		Component(node: AST.Component, ctx: { next: () => void }) {
			// Always recurse into children so nested Mdz components are found
			ctx.next();

			if (!mdz_names.has(node.name)) return;

			total_usages.set(node.name, (total_usages.get(node.name) ?? 0) + 1);

			// Skip if spread attributes present — can't determine content statically
			if (node.attributes.some((attr) => attr.type === 'SpreadAttribute')) return;

			const content_attr = find_attribute(node, 'content');
			if (!content_attr) return;

			// Extract optional static base prop for relative path resolution.
			// If base is present but dynamic, skip precompilation entirely —
			// MdzPrecompiled doesn't resolve relative paths at runtime,
			// so precompiling with unresolved relative links would be wrong.
			const base_attr = find_attribute(node, 'base');
			let base: string | undefined;
			if (base_attr) {
				const base_value = extract_static_string(base_attr.value, context.bindings);
				if (base_value === null) return; // dynamic base — fall back to runtime
				base = base_value;
			}

			// `inline` decides the markup, not just the wrapper — a lone paragraph is
			// unwrapped — so a dynamic value can't be precompiled. The attribute stays
			// in the output for `MdzPrecompiled`'s wrapper.
			const inline_attr = find_attribute(node, 'inline');
			const inline = inline_attr ? extract_static_boolean(inline_attr.value) : false;
			if (inline === null) return; // dynamic inline — fall back to runtime

			// precompiled markup carries no source offsets, so content that asks for
			// them renders at runtime; a static `false` asks for nothing and is dropped
			const source_offsets_attr = find_attribute(node, 'source_offsets');
			if (source_offsets_attr && extract_static_boolean(source_offsets_attr.value) !== false) {
				return;
			}

			// Collect attributes to exclude from precompiled output
			const exclude_attrs: Set<AST.Attribute> = new Set([content_attr]);
			if (base_attr) exclude_attrs.add(base_attr);
			if (source_offsets_attr) exclude_attrs.add(source_offsets_attr);

			// Extract static string value
			const content_value = extract_static_string(content_attr.value, context.bindings);
			if (content_value !== null) {
				const result = render_static_mdz(content_value, base, inline, context);
				if (result === null) return; // leave for the runtime

				const consumed = collect_consumed_bindings(content_attr.value, context.bindings);
				const replacement = build_replacement(node, exclude_attrs, result.markup, context.source);
				transformed_usages.set(node.name, (transformed_usages.get(node.name) ?? 0) + 1);
				transformations.push({
					start: node.start,
					end: node.end,
					replacement,
					required_imports: result.imports,
					consumed_bindings: consumed,
					component_node: node
				});
				return;
			}

			// Try conditional chain (handles both simple and nested ternaries)
			const chain = try_extract_conditional_chain(
				content_attr.value,
				context.source,
				context.bindings
			);
			if (chain === null) return;

			// Parse and render each branch
			const branch_results: Array<{ markup: string; imports: Map<string, PreprocessImportInfo> }> =
				[];
			for (const branch of chain) {
				const result = render_static_mdz(branch.value, base, inline, context);
				if (result === null) return; // leave for the runtime
				branch_results.push({ markup: result.markup, imports: result.imports });
			}

			// Build {#if}/{:else if}/{:else} markup
			let children_markup = '';
			for (let i = 0; i < chain.length; i++) {
				const branch = chain[i]!;
				const result = branch_results[i]!;
				if (i === 0) {
					children_markup += `{#if ${branch.test_source}}${result.markup}`;
				} else if (branch.test_source !== null) {
					children_markup += `{:else if ${branch.test_source}}${result.markup}`;
				} else {
					children_markup += `{:else}${result.markup}`;
				}
			}
			children_markup += '{/if}';

			const replacement = build_replacement(node, exclude_attrs, children_markup, context.source);

			// Merge imports from all branches
			const merged_imports: Map<string, PreprocessImportInfo> = new Map();
			for (const result of branch_results) {
				for (const [name, info] of result.imports) {
					merged_imports.set(name, info);
				}
			}

			const consumed = collect_consumed_bindings(content_attr.value, context.bindings);
			transformed_usages.set(node.name, (transformed_usages.get(node.name) ?? 0) + 1);
			transformations.push({
				start: node.start,
				end: node.end,
				replacement,
				required_imports: merged_imports,
				consumed_bindings: consumed,
				component_node: node
			});
		}
	});

	return { transformations, total_usages, transformed_usages };
};

/**
 * Removes the `const`s that the transformations resolved and that nothing else references.
 *
 * Leaves a statement with several declarators (`const a = 'x', b = 'y'`), and anything in the
 * module script, which could be exported.
 */
const remove_dead_const_bindings = (
	s: MagicString,
	ast: AST.Root,
	transformations: Array<MdzTransformation>,
	source: string
): void => {
	// Collect all consumed binding names across transformations
	const all_consumed: Set<string> = new Set();
	for (const t of transformations) {
		for (const name of t.consumed_bindings) {
			all_consumed.add(name);
		}
	}
	if (all_consumed.size === 0) return;

	const instance = ast.instance;
	if (!instance) return;

	// Build a skip set of transformed component nodes so their attribute
	// expressions (which still contain the old identifiers) don't false-match
	const skip: Set<unknown> = new Set();
	for (const t of transformations) {
		skip.add(t.component_node);
	}

	for (const name of all_consumed) {
		// Find the VariableDeclaration containing this binding in instance script
		let declaration_node: (VariableDeclaration & { start: number; end: number }) | null = null;
		for (const node of instance.content.body) {
			if (node.type !== 'VariableDeclaration' || node.kind !== 'const') continue;
			for (const decl of node.declarations) {
				if (decl.id.type === 'Identifier' && decl.id.name === name) {
					declaration_node = node as VariableDeclaration & { start: number; end: number };
					break;
				}
			}
			if (declaration_node) break;
		}

		if (!declaration_node) continue;

		// Only handle single-declarator statements
		if (declaration_node.declarations.length !== 1) continue;

		// Check if the identifier is referenced anywhere else
		const id_skip = new Set([...skip, declaration_node]);

		// Check instance script (excluding the declaration itself)
		if (has_identifier_in_tree(instance.content, name, id_skip)) continue;

		// Check module script
		if (ast.module?.content && has_identifier_in_tree(ast.module.content, name)) continue;

		// Check template — skip transformed component nodes whose attribute expressions
		// still contain the old identifier references in the AST
		if (has_identifier_in_tree(ast.fragment, name, id_skip)) continue;

		remove_variable_declaration(s, declaration_node, source);
		// Add to skip set so chained dead const checks don't find references to this removed node
		skip.add(declaration_node);
	}
};

/**
 * Builds the `MdzPrecompiled` that replaces an `Mdz`. Attributes other than `exclude_attrs` are
 * copied from the source verbatim.
 */
const build_replacement = (
	node: AST.Component,
	exclude_attrs: ReadonlySet<AST.Attribute>,
	children_markup: string,
	source: string
): string => {
	const other_attr_ranges: Array<{ start: number; end: number }> = [];
	for (const attr of node.attributes) {
		if (exclude_attrs.has(attr as AST.Attribute)) continue;
		other_attr_ranges.push({ start: attr.start, end: attr.end });
	}

	// Build opening tag with MdzPrecompiled name
	let opening = `<${PRECOMPILED_NAME}`;
	for (const range of other_attr_ranges) {
		opening += ' ' + source.slice(range.start, range.end);
	}
	opening += '>';

	return `${opening}${children_markup}</${PRECOMPILED_NAME}>`;
};

/** How to remove one unused `Mdz` import. */
interface ImportRemovalAction {
	node: PositionedImportDeclaration;
	/** 'full' removes the entire declaration; 'partial' removes only the `Mdz` specifier. */
	kind: 'full' | 'partial';
	/** For partial removal: the specifier to remove. */
	specifier_to_remove?: ImportDeclaration['specifiers'][number];
}

/**
 * Finds the `Mdz` imports to remove: those whose template usages were all transformed and that
 * nothing else references, the compiled markup included. When the declaration imports other
 * names, only one `Mdz` specifier goes.
 */
const find_removable_mdz_imports = (
	ast: AST.Root,
	mdz_names: Map<string, ResolvedComponentImport>,
	total_usages: Map<string, number>,
	transformed_usages: Map<string, number>,
	transformations: Array<MdzTransformation>
): Map<string, ImportRemovalAction> => {
	const removable: Map<string, ImportRemovalAction> = new Map();

	for (const [name, { import_node, specifier }] of mdz_names) {
		const total = total_usages.get(name) ?? 0;
		const transformed = transformed_usages.get(name) ?? 0;

		if (total === 0 || transformed < total) continue;

		// The options can register `Mdz` itself as a component
		if (transformations.some((t) => t.required_imports.has(name))) continue;

		// Check if identifier is referenced elsewhere in the AST
		const skip: Set<unknown> = new Set([import_node]);

		// Check instance script body (excluding the import itself)
		if (ast.instance?.content && has_identifier_in_tree(ast.instance.content, name, skip)) {
			continue;
		}

		// Check module script body (excluding the import itself)
		if (ast.module?.content && has_identifier_in_tree(ast.module.content, name, skip)) {
			continue;
		}

		// Check template for expression references (Component.name is a string, not Identifier)
		if (has_identifier_in_tree(ast.fragment, name)) {
			continue;
		}

		// One declaration can import `Mdz` under two names, and a second edit would undo the first
		if ([...removable.values()].some((action) => action.node === import_node)) continue;

		const positioned_node = import_node as PositionedImportDeclaration;
		if (import_node.specifiers.length === 1) {
			removable.set(name, { node: positioned_node, kind: 'full' });
		} else {
			removable.set(name, {
				node: positioned_node,
				kind: 'partial',
				specifier_to_remove: specifier
			});
		}
	}

	return removable;
};

/**
 * Adds the imports that the transformations need and neither script has, and removes the unused
 * `Mdz` ones.
 */
const manage_imports = (
	s: MagicString,
	ast: AST.Root,
	transformations: Array<MdzTransformation>,
	removable_imports: Map<string, ImportRemovalAction>,
	compiled_component_import: string,
	source: string
): void => {
	const required: Map<string, PreprocessImportInfo> = new Map();
	for (const t of transformations) {
		for (const [name, info] of t.required_imports) {
			required.set(name, info);
		}
	}

	// Always need MdzPrecompiled when transformations occur
	required.set(PRECOMPILED_NAME, { path: compiled_component_import, kind: 'default' });

	// A name that's taken is the same import, because `has_name_clash` ruled out any other
	const to_add: Map<string, PreprocessImportInfo> = new Map();
	for (const [name, info] of required) {
		if (!resolve_component_names(ast, [info.path]).has(name)) to_add.set(name, info);
	}

	const script = ast.instance;

	// Separate full removals from partial removals
	const full_removals: Set<PositionedImportDeclaration> = new Set();
	const partial_removals: Array<ImportRemovalAction> = [];
	for (const [, action] of removable_imports) {
		if (action.kind === 'full') {
			full_removals.add(action.node);
		} else {
			partial_removals.push(action);
		}
	}

	if (!script) {
		// No instance script — add one with the required imports. Any `Mdz` import is
		// in the module script
		if (to_add.size > 0) {
			const lines = generate_import_lines(to_add);
			if (ast.module) {
				s.appendLeft(ast.module.end, `\n\n<script lang="ts">\n${lines}\n</script>`);
			} else {
				s.prepend(`<script lang="ts">\n${lines}\n</script>\n\n`);
			}
		}
		// Remove Mdz imports from module script if removable
		for (const node of full_removals) {
			remove_import_declaration(s, node, source);
		}
		// Apply partial removals
		for (const action of partial_removals) {
			remove_import_specifier(s, action.node, action.specifier_to_remove!, source);
		}
		return;
	}

	const insert_pos = find_import_insert_position(script);

	// Overwrite one full removal with a new import, the one at `insert_pos` if any, because
	// removing it would drop what `appendLeft` puts there
	let overwrite_target: PositionedImportDeclaration | null = null;
	if (to_add.size > 0) {
		for (const node of full_removals) {
			if (!overwrite_target || node.end === insert_pos) overwrite_target = node;
		}
	}
	if (overwrite_target) {
		let line_start = overwrite_target.start;
		while (line_start > 0 && (source[line_start - 1] === '\t' || source[line_start - 1] === ' ')) {
			line_start--;
		}
		const indent = source.slice(line_start, overwrite_target.start);
		const precompiled = to_add.get(PRECOMPILED_NAME);
		const written = new Map(precompiled ? [[PRECOMPILED_NAME, precompiled]] : to_add);
		s.overwrite(line_start, overwrite_target.end, generate_import_lines(written, indent));
		for (const name of written.keys()) to_add.delete(name);
	}

	// A partial removal that ends at `insert_pos` would drop what `appendLeft` puts there, so it
	// writes the new imports itself
	let partial_carrier: ImportRemovalAction | null = null;
	if (to_add.size > 0 && partial_removals.length > 0) {
		for (const action of partial_removals) {
			if (action.node.end === insert_pos) {
				partial_carrier = action;
				break;
			}
		}
	}

	// Add remaining imports — either bundled with a partial removal or via appendLeft
	let carrier_lines = '';
	if (partial_carrier && to_add.size > 0) {
		carrier_lines = '\n' + generate_import_lines(to_add);
		to_add.clear();
	}
	if (to_add.size > 0) {
		const lines = generate_import_lines(to_add);
		s.appendLeft(insert_pos, '\n' + lines);
	}

	// Remove remaining full Mdz imports (skip the overwrite target)
	for (const node of full_removals) {
		if (node === overwrite_target) continue;
		remove_import_declaration(s, node, source);
	}

	// Apply partial import removals
	for (const action of partial_removals) {
		remove_import_specifier(
			s,
			action.node,
			action.specifier_to_remove!,
			source,
			action === partial_carrier ? carrier_lines : ''
		);
	}
};
