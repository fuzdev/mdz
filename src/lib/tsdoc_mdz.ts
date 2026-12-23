/**
 * Converts TSDoc syntax to mdz, for rendering doc comments.
 *
 * @module
 */

import { mdz_is_url } from './mdz_helpers.ts';

/** Formats a reference as mdz: a URL as it is, and anything else as a code span. */
const format_reference = (ref: string): string => (mdz_is_url(ref) ? ref : `\`${ref}\``);

/**
 * Matches an inline `{@link …}` or `{@see …}`, capturing what follows the tag name. The first
 * alternative consumes a code span, or everything after an unclosed backtick, so that a link there
 * isn't converted.
 */
const INLINE_LINK_PATTERN = /`[^`]*(?:`|$)|\{@(?:link|see)\s([^{}]+)\}/g;

/** Matches content whose first word has an inline link in it. */
const LEADING_INLINE_LINK_PATTERN = /^[^\s`]*\{@(?:link|see)\s[^{}]+\}/;

/** Converts what an inline link holds after its tag name. */
const convert_inline_link = (content: string): string => {
	const inner = content.trim();

	// Pipe separator takes precedence (TSDoc canonical form)
	const pipe_index = inner.indexOf('|');
	if (pipe_index !== -1) {
		const reference = inner.slice(0, pipe_index).trim();
		const display_text = inner.slice(pipe_index + 1).trim();
		return `[${display_text}](${reference})`;
	}

	// Space-separated form: TS accepts `{@link url text}` as equivalent to `{@link url|text}`.
	// Only treat space as a separator when the first token looks like a link target (URL),
	// so identifier-style references like `module.function` aren't split.
	const space_index = inner.indexOf(' ');
	if (space_index !== -1) {
		const reference = inner.slice(0, space_index);
		if (mdz_is_url(reference)) {
			const display_text = inner.slice(space_index + 1).trim();
			return `[${display_text}](${reference})`;
		}
	}

	return format_reference(inner);
};

/**
 * Converts the raw content of a TSDoc `@see` tag to mdz:
 *
 * - `{@link url|text}` and `{@link url text}` become `[text](url)`
 * - `{@link url}` becomes the bare URL, which mdz links
 * - `{@link identifier}` becomes `` `identifier` ``, and `{@see …}` works like `{@link …}`
 * - a bare URL stays, along with any text after it
 * - `[text](url)` or a code span at the start stays, along with any text after it
 * - anything else gets its first word wrapped in backticks, with the text after it kept
 *
 * A `{@link …}` converts anywhere in the content except in a code span or after an unclosed
 * backtick, and only when it holds no other brace. When the first word has a link that converts,
 * no word gets wrapped.
 */
export const mdz_from_tsdoc = (content: string): string => {
	const trimmed = content.trim();
	if (!trimmed) return '';

	const converted = trimmed.replace(INLINE_LINK_PATTERN, (match, inner: string | undefined) =>
		inner === undefined ? match : convert_inline_link(inner)
	);

	if (LEADING_INLINE_LINK_PATTERN.test(trimmed)) return converted;

	// Pass through bare markdown links (`[text](url)` optionally followed by description)
	// so authors can write `@see [text](url) for context` directly.
	if (converted.charCodeAt(0) === 91 /* [ */ && /^\[[^\]]+\]\([^)\s]+\)/.test(converted)) {
		return converted;
	}

	// Pass through content that opens with a backtick: a leading code span is already mdz,
	// and wrapping it again would leave both spans literal. An unclosed one is returned as
	// written too, since adding a backtick the author didn't write can't make it a span.
	if (converted.charCodeAt(0) === 96 /* ` */) {
		return converted;
	}

	// Split at the first space: first token is the reference, rest is description
	const space_index = converted.indexOf(' ');
	if (space_index === -1) {
		return format_reference(converted);
	}

	const reference = converted.slice(0, space_index);
	const description = converted.slice(space_index); // preserve leading space
	return format_reference(reference) + description;
};
