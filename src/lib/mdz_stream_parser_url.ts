/**
 * Auto-link handlers for the streaming mdz parser. A URL or path streams as plain text while it's
 * scanned (see `PendingUrl`), and a `wrap` turns that text into a link once its end is found.
 *
 * One that was still held when the input ended needs no scanning state. The `*_forced` handlers
 * emit it as a `Link` with an `open` and a `close`.
 *
 * @module
 */

import {
	NEWLINE,
	SPACE,
	TAB,
	PERIOD,
	LEFT_PAREN,
	RIGHT_PAREN,
	SLASH,
	ascii_to_lower,
	is_bare_path_prefix,
	is_delimiter_outer_blocker,
	scan_uri_chars_end,
	is_path_boundary,
	is_valid_path_char,
	is_word_char,
	match_url_prefix_case_insensitive,
	mdz_trim_url_punctuation
} from './mdz_helpers.ts';
import {
	type MdzStreamParserState,
	type TryResult,
	accumulate_text,
	alloc_id,
	emit,
	ensure_paragraph,
	flush_text,
	is_run_boundary,
	offset,
	revert_failed_close
} from './mdz_stream_parser_state.ts';

const HTTPS_PREFIX = 'https://';
const HTTP_PREFIX = 'http://';

/**
 * Try to parse a whole URL at `pos` once the input has ended.
 *
 * @nodocs
 */
export const try_auto_url_forced = (state: MdzStreamParserState): TryResult => {
	if (state.prev_char !== -1 && is_word_char(state.prev_char)) return 'not_match';

	const prefix_len = match_url_prefix_case_insensitive(state.buffer, state.pos);
	if (prefix_len === 0) return 'not_match';

	// must have content after protocol
	if (state.pos + prefix_len >= state.buffer.length) return 'not_match';
	const after = state.buffer.charCodeAt(state.pos + prefix_len);
	if (after === SPACE || after === NEWLINE) return 'not_match';

	return scan_auto_link_forced(state, 'external');
};

/** @nodocs */
export const try_auto_path_relative = (state: MdzStreamParserState, forced = false): TryResult => {
	// must be at a path boundary (start, whitespace, or `(`)
	if (!is_path_boundary(state.prev_char, state.before_prev_char)) return 'not_match';

	// check for ./ or ../
	const remaining = state.buffer.length - state.pos;
	if (remaining < 3) return forced ? 'not_match' : 'need_more';

	if (
		state.buffer.charCodeAt(state.pos + 1) === PERIOD &&
		state.buffer.charCodeAt(state.pos + 2) === SLASH
	) {
		// ../
		if (remaining < 4) return forced ? 'not_match' : 'need_more';
		const after = state.buffer.charCodeAt(state.pos + 3);
		if (after === SPACE || after === NEWLINE || after === TAB || after === SLASH) {
			return 'not_match';
		}
		if (forced) return scan_auto_link_forced(state, 'internal');
		start_pending_url(state, 'internal');
		return 'consumed';
	}

	if (state.buffer.charCodeAt(state.pos + 1) === SLASH) {
		// ./
		const after = state.buffer.charCodeAt(state.pos + 2);
		if (after === SPACE || after === NEWLINE || after === TAB || after === SLASH) {
			return 'not_match';
		}
		if (forced) return scan_auto_link_forced(state, 'internal');
		start_pending_url(state, 'internal');
		return 'consumed';
	}

	return 'not_match';
};

/**
 * Start scanning a path whose prefix has already been checked. This consumes nothing.
 *
 * @nodocs
 */
export const start_pending_url = (
	state: MdzStreamParserState,
	link_type: 'external' | 'internal'
): void => {
	flush_text(state);
	ensure_paragraph(state);
	state.active_text_id = null;
	state.pending_url = {
		url_text: '',
		start: offset(state),
		link_type,
		confirmed: true,
		viable_https: false,
		viable_http: false,
		// a path opened by `(` ends at the `)` matching it
		paren_depth: state.prev_char === LEFT_PAREN ? 0 : -1
	};
	// don't advance pos — URL chars start at current position, handled by process_url_content
};

/**
 * Start scanning what may be a URL, at its `h`. This consumes nothing.
 *
 * @nodocs
 */
export const start_speculative_url = (state: MdzStreamParserState): void => {
	flush_text(state);
	ensure_paragraph(state);
	state.active_text_id = null;
	state.pending_url = {
		url_text: '',
		start: offset(state),
		link_type: 'external',
		confirmed: false,
		viable_https: true,
		viable_http: true,
		paren_depth: -1
	};
};

/**
 * Match one more char of `http://` or `https://`, or stop the scan at a mismatch, which leaves the
 * text plain. The scheme matches in any case, and the reference keeps the case it had.
 *
 * @nodocs
 */
export const process_url_prefix = (state: MdzStreamParserState): void => {
	const pu = state.pending_url!;
	const char_code = state.buffer.charCodeAt(state.pos);
	const pos = pu.url_text.length;

	// scheme letters (positions 0-4) match case-insensitively;
	// `:` and `/` (positions 5-7 for https, 4-6 for http) are literal.
	const cmp_code = pos < 5 ? ascii_to_lower(char_code) : char_code;

	// narrow viable prefixes
	if (
		pu.viable_https &&
		(pos >= HTTPS_PREFIX.length || cmp_code !== HTTPS_PREFIX.charCodeAt(pos))
	) {
		pu.viable_https = false;
	}
	if (pu.viable_http && (pos >= HTTP_PREFIX.length || cmp_code !== HTTP_PREFIX.charCodeAt(pos))) {
		pu.viable_http = false;
	}

	if (!pu.viable_https && !pu.viable_http) {
		// no viable prefix — cancel speculation, don't consume char
		state.pending_url = null;
		return;
	}

	// char matches — accumulate as text
	accumulate_text(state, state.buffer[state.pos]!, offset(state));
	pu.url_text += state.buffer[state.pos];
	state.pos++;
	state.column++;
	state.prev_char = char_code;

	// check if a prefix is fully confirmed
	if (
		(pu.viable_https && pos + 1 === HTTPS_PREFIX.length) ||
		(pu.viable_http && pos + 1 === HTTP_PREFIX.length)
	) {
		pu.confirmed = true;
	}
};

/**
 * Scan more of the pending URL or path. The first char that can't be part of it completes the link
 * and isn't consumed. When `forced`, so does the end of the buffer.
 *
 * @nodocs
 */
export const process_url_content = (state: MdzStreamParserState, forced: boolean): void => {
	// speculative prefix matching phase
	if (!state.pending_url!.confirmed) {
		process_url_prefix(state);
		return;
	}

	const pu = state.pending_url!;
	const start = state.pos;
	while (state.pos < state.buffer.length) {
		const c = state.buffer.charCodeAt(state.pos);
		if (!is_valid_path_char(c)) break;
		if (pu.paren_depth !== -1) {
			if (c === LEFT_PAREN) pu.paren_depth++;
			else if (c === RIGHT_PAREN) {
				if (pu.paren_depth === 0) break;
				pu.paren_depth--;
			}
		}
		state.pos++;
	}

	if (state.pos > start) {
		const text = state.buffer.slice(start, state.pos);
		accumulate_text(state, text, offset(state, start));
		pu.url_text += text;
		state.prev_char = state.buffer.charCodeAt(state.pos - 1);
		state.column += state.pos - start;
	}

	// a terminator in the buffer ends the URL (not consumed — the outer loop
	// handles it); at EOF in forced mode the buffer end does
	if (state.pos < state.buffer.length || forced) {
		flush_text(state);
		complete_pending_url(state);
	}
};

/** The char code at `pos`, or `-1` at the end of the buffer. */
const char_after_pos = (state: MdzStreamParserState): number =>
	state.pos < state.buffer.length ? state.buffer.charCodeAt(state.pos) : -1;

/**
 * Reverts the open emphasis spans whose closer turned out to be inside an auto-link. The lexer
 * takes the first occurrence of a delimiter as the only candidate to close its span. When that one
 * is inside the link, the span can't form, and the char after it decides what else is lost:
 *
 * - If it could have closed the span, the lexer has parsed the whole span on that assumption.
 *   Everything opened inside is lost too, except links, which the lexer doesn't bound by the span
 *   around them.
 * - If the char after it blocks it (`is_delimiter_outer_blocker`), only the opener is lost.
 *
 * So the outermost span of the first kind reverts along with every frame above it but links. Each
 * span of the second kind below that reverts alone.
 *
 * Call this after emitting the link, since its `wrap` can't come after the reverts
 * (`MdzOpcodeRevert`).
 *
 * @param scanned - the scanned URL or path, which starts with `reference` and includes any trimmed
 *   end
 * @param after_scanned - the char code after `scanned`, or `-1` at the end of the input
 */
const revert_spans_closed_inside = (
	state: MdzStreamParserState,
	reference: string,
	scanned: string,
	after_scanned: number
): void => {
	let run_start = 0;
	for (let i = state.stack.length - 1; i >= 0; i--) {
		if (is_run_boundary(state.stack[i]!.node_type)) {
			run_start = i + 1;
			break;
		}
	}
	let paired = -1; // lowest span pairing inside the reference
	const rejected: Array<number> = []; // spans whose candidate's boundary is blocked, ascending
	for (let i = run_start; i < state.stack.length && paired === -1; i++) {
		const entry = state.stack[i]!;
		const { node_type, delimiter } = entry;
		if (node_type !== 'Bold' && node_type !== 'Strikethrough' && node_type !== 'Italic') continue;
		const k = reference.indexOf(delimiter);
		if (k === -1) continue;
		// the candidate's inner side is a reference char, never whitespace, so
		// only its outer side can block it
		const after_index = k + delimiter.length;
		const after = after_index < scanned.length ? scanned.charCodeAt(after_index) : after_scanned;
		if (after !== -1 && is_delimiter_outer_blocker(after, delimiter)) rejected.push(i);
		else paired = i;
	}
	if (paired !== -1) {
		for (let i = state.stack.length - 1; i >= paired; i--) {
			if (state.stack[i]!.node_type !== 'Link') revert_failed_close(state, i);
		}
	}
	// below `paired` (or with nothing paired) — highest first, so the indices
	// below each revert stay valid
	for (let r = rejected.length - 1; r >= 0; r--) {
		revert_failed_close(state, rejected[r]!);
	}
};

/**
 * End the scan and wrap its text in a link, leaving out trailing punctuation. The text stays plain
 * when nothing is left after `./`, `../`, or the scheme. Call `flush_text` first.
 *
 * @nodocs
 */
export const complete_pending_url = (state: MdzStreamParserState): void => {
	const pu = state.pending_url!;
	state.pending_url = null;

	// unconfirmed speculative prefix (e.g. a trailing `ht` at EOF) can never
	// become a URL — paths start confirmed, URLs confirm only on a full
	// `https://`/`http://` match; text stays as plain text
	if (!pu.confirmed) return;

	const reference = mdz_trim_url_punctuation(pu.url_text);
	if (reference.length === 0) return; // empty after trimming — text stays as plain text
	// a bare path prefix (`./`, `../`) left after trimming isn't a path — text stays
	if (pu.link_type === 'internal' && is_bare_path_prefix(reference)) return;

	// for external URLs, must have content after protocol prefix
	if (pu.link_type === 'external') {
		const prefix_len = match_url_prefix_case_insensitive(reference, 0);
		if (reference.length < prefix_len + 1) return; // just protocol, no content
	}

	const text_id = state.active_text_id;
	if (text_id === null) return; // no text node to wrap (shouldn't happen)

	const trim_end = pu.url_text.length - reference.length;
	const wrap_id = alloc_id(state);
	const url_end = pu.start + reference.length;

	if (trim_end > 0) {
		const trim_id = alloc_id(state);
		emit(state, {
			type: 'wrap',
			id: wrap_id,
			node_type: 'Link',
			target_id: text_id,
			reference,
			link_type: pu.link_type,
			start: pu.start,
			end: url_end,
			trim_end,
			trim_id
		});
		state.active_text_id = trim_id;
		revert_spans_closed_inside(state, reference, pu.url_text, char_after_pos(state));
	} else {
		emit(state, {
			type: 'wrap',
			id: wrap_id,
			node_type: 'Link',
			target_id: text_id,
			reference,
			link_type: pu.link_type,
			start: pu.start,
			end: url_end
		});
		state.active_text_id = null;
		revert_spans_closed_inside(state, reference, pu.url_text, char_after_pos(state));
	}
};

/**
 * Parse a whole auto-link at `pos` once the input has ended. The counterpart of
 * `process_url_content` and `complete_pending_url`.
 *
 * @nodocs
 */
export const scan_auto_link_forced = (
	state: MdzStreamParserState,
	link_type: 'external' | 'internal'
): TryResult => {
	// a path opened by `(` ends at the `)` matching it
	const i = scan_uri_chars_end(
		state.buffer,
		state.pos,
		link_type === 'internal' && state.prev_char === LEFT_PAREN
	);

	let reference = state.buffer.slice(state.pos, i);
	reference = mdz_trim_url_punctuation(reference);
	if (reference.length === 0) return 'not_match';
	if (link_type === 'internal' && is_bare_path_prefix(reference)) return 'not_match';

	// for external URLs, must have content after protocol prefix
	if (link_type === 'external') {
		const prefix_len = match_url_prefix_case_insensitive(reference, 0);
		if (reference.length < prefix_len + 1) return 'not_match';
	}

	const end_pos = state.pos + reference.length;
	const link_start = offset(state);
	const link_end = offset(state, end_pos);

	flush_text(state);
	ensure_paragraph(state);

	const link_id = alloc_id(state);
	emit(state, { type: 'open', id: link_id, node_type: 'Link', start: link_start });
	const text_id = alloc_id(state);
	emit(state, {
		type: 'text',
		id: text_id,
		content: reference,
		text_type: 'Text',
		start: link_start,
		end: link_end
	});
	emit(state, { type: 'close', id: link_id, end: link_end, reference, link_type });

	state.active_text_id = null;
	state.column += end_pos - state.pos;
	state.prev_char = reference.charCodeAt(reference.length - 1);
	state.pos = end_pos;
	revert_spans_closed_inside(
		state,
		reference,
		state.buffer.slice(link_start - state.base_offset, i),
		i < state.buffer.length ? state.buffer.charCodeAt(i) : -1
	);
	return 'consumed';
};
