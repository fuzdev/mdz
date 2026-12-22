/**
 * Converts TSDoc syntax to mdz, for rendering doc comments.
 *
 * @module
 */

import { mdz_is_url } from './mdz_helpers.ts';

/** Formats a reference as mdz: a URL as it is, and anything else as a code span. */
const format_reference = (ref: string): string => (mdz_is_url(ref) ? ref : `\`${ref}\``);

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
 * A `{@link …}` converts only when it's the whole content, not inside other text.
 */
export const mdz_from_tsdoc = (content: string): string => {
	const trimmed = content.trim();
	if (!trimmed) return '';

	// Check for {@link ...} or {@see ...} syntax
	const link_match = /^\{@(?:link|see)\s+([^}]+)\}$/.exec(trimmed);
	if (link_match) {
		const inner = link_match[1]!.trim();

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
	}

	// Pass through bare markdown links (`[text](url)` optionally followed by description)
	// so authors can write `@see [text](url) for context` directly.
	if (trimmed.charCodeAt(0) === 91 /* [ */ && /^\[[^\]]+\]\([^)\s]+\)/.test(trimmed)) {
		return trimmed;
	}

	// Pass through content that opens with a backtick: a leading code span is already mdz,
	// and wrapping it again would leave both spans literal. An unclosed one is returned as
	// written too, since adding a backtick the author didn't write can't make it a span.
	if (trimmed.charCodeAt(0) === 96 /* ` */) {
		return trimmed;
	}

	// Split at the first space: first token is the reference, rest is description
	const space_index = trimmed.indexOf(' ');
	if (space_index === -1) {
		return format_reference(trimmed);
	}

	const reference = trimmed.slice(0, space_index);
	const description = trimmed.slice(space_index); // preserve leading space
	return format_reference(reference) + description;
};
