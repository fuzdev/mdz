import type { Component } from 'svelte';

import { create_context } from './context_helpers.ts';

/**
 * The attributes a registered component receives as props: a list of allowed
 * names, or `'all'` to pass every attribute through. Attributes outside the
 * list are dropped (DEV-warned).
 */
export type MdzComponentProps = ReadonlyArray<string> | 'all';

/** A component registry entry that allows attributes through as props. */
export interface MdzComponentConfig {
	component: Component<any, any>;
	/** Attribute names passed as props, or `'all'`; omitted passes none. */
	props?: MdzComponentProps;
}

/**
 * The Svelte components usable in mdz content, by tag name. Names start with an uppercase
 * letter, since a lowercase tag is an element (see `MdzElements`).
 *
 * A bare component receives no props: the tag's attributes are dropped. A `MdzComponentConfig`
 * names the attributes that pass through as props:
 *
 * ```ts
 * new Map([
 * 	['Alert', {component: Alert, props: ['status']}], // `<Alert status="error">`
 * 	['Note', Note], // `<Note>`, attributes dropped
 * ]);
 * ```
 *
 * Attribute values are whatever the content's author wrote, as strings (or `true` for bare
 * names), so with untrusted content, allow only props the component treats safely.
 * `props: 'all'` passes everything: a component that spreads rest props onto an element then
 * forwards `style`, `href`, and the like.
 */
// props pass through untyped (`string | true`); a typed registry is a separate concern
export type MdzComponents = Map<string, Component<any, any> | MdzComponentConfig>;

/**
 * The HTML elements usable in mdz content, by tag name: `['aside', true]` allows
 * `<aside>...</aside>`. With any value but `true`, `false` included, the tag is treated as
 * unregistered: it shows as inert text around its children.
 *
 * Attributes are limited to `ALLOWED_ELEMENT_ATTRIBUTES`, but nothing limits which elements can be
 * registered. `class` is one of them, so content can use any class the page defines. With untrusted
 * content, leave out those that act on their own text, like `script` and `style`.
 */
export type MdzElements = Map<string, boolean>;

/**
 * CSS `white-space` values for the `whitespace` props. `pre-line` renders every newline as a
 * line break, for chat-style input. `pre-wrap` also preserves spaces and tabs.
 */
export type MdzWhitespace = 'normal' | 'nowrap' | 'pre' | 'pre-wrap' | 'pre-line' | 'break-spaces';

/**
 * Context for the components usable in mdz content, none by default. Set a getter, like
 * `() => components`, so that changes are reflected reactively.
 */
export const mdz_components_context = create_context<() => MdzComponents | undefined>();

/**
 * Context for the HTML elements usable in mdz content, none by default. Set a getter, like
 * `() => elements`, so that changes are reflected reactively.
 */
export const mdz_elements_context = create_context<() => MdzElements | undefined>();

/**
 * Context for the path that `./` and `../` links resolve against: with `/docs/usage/`, `./grammar`
 * links to `/docs/usage/grammar`. A bare `grammar` stays as written. When it's not set or is empty,
 * the `href` is the reference as written, for the browser to resolve.
 *
 * Leave out SvelteKit's base path, which the renderers prepend. Set a getter, like
 * `() => base`, so that changes are reflected reactively.
 */
export const mdz_base_context = create_context<() => string | undefined>();

/**
 * The source offsets an injected `code` or `codeblock` component receives under `Mdz`'s
 * `source_offsets`: its node's `start` and `end`. They are `undefined` when that's off, and in
 * `MdzStream`. They're named as the attributes, so a component that spreads rest props onto its
 * root element carries them with no changes.
 */
// a type literal, not an interface: the implicit index signature keeps the
// component types assignable from components whose props have index signatures
// (any spreading `SvelteHTMLElements` rest props, like `DocsLink` and `Code`)
export type MdzSourceOffsetProps = {
	'data-mdz-start'?: number;
	'data-mdz-end'?: number;
};

/**
 * Component that renders an inline `` `code` `` span. Receives the raw span
 * content as `reference` — the prop name matches `fuz_ui`'s `DocsLink`, so it
 * can be injected directly to auto-link backticked API identifiers.
 */
export type MdzCodeComponent = Component<{ reference: string } & MdzSourceOffsetProps>;

/**
 * Context for overriding how inline `` `code` `` spans render, via a getter
 * function. When not set, inline code renders as a plain `<code>` element.
 */
export const mdz_code_context = create_context<() => MdzCodeComponent | undefined>();

/**
 * Component that renders a fenced code block. Receives `lang` and `content`, matching
 * `@fuzdev/fuz_code`'s `Code`, so it can be injected directly for syntax highlighting.
 */
export type MdzCodeblockComponent = Component<
	{ lang: string | null; content: string } & MdzSourceOffsetProps
>;

/**
 * Context for overriding how fenced code blocks render, via a getter function.
 * When not set, code blocks render as a plain `<pre><code>` element.
 */
export const mdz_codeblock_context = create_context<() => MdzCodeblockComponent | undefined>();

interface MdzGetterContext<T> {
	get_maybe(): (() => T | undefined) | undefined;
	set(value: () => T | undefined): unknown;
}

/**
 * Sets an mdz context to a getter that prefers `value_fn` and falls back to the enclosing
 * context's value when `value_fn()` is `undefined`. The two are never merged: a components map
 * set here hides the enclosing one whole. Call it during component initialization.
 *
 * @param value_fn - a getter, not a snapshot, so that prop changes stay reactive
 */
export const mdz_set_context_with_fallback = <T>(
	context: MdzGetterContext<T>,
	value_fn: () => T | undefined
): void => {
	const ancestor = context.get_maybe();
	context.set(() => value_fn() ?? ancestor?.());
};
