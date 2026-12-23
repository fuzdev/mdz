/**
 * The streaming parser for mdz. `MdzStreamParser` takes text in chunks and emits opcodes (see
 * `mdz_opcodes.ts`) for a renderer to apply as they come. It renders ambiguous syntax
 * optimistically, corrects a wrong guess with another opcode, and never parses again what it has
 * emitted.
 *
 * The design follows ideas from [@pngwn.at](https://bsky.app/profile/pngwn.at/post/3mi527zntb22n):
 * restrict the syntax so that streaming is tractable, render optimistically, and emit serializable
 * opcodes that any renderer can consume.
 *
 * This module holds the class, the loops that dispatch on the next character, and blockquotes,
 * which run those loops on a nested state. The other handlers are in the `mdz_stream_parser_*.ts`
 * modules, over the state in `mdz_stream_parser_state.ts`.
 *
 * @example
 * ```ts
 * const parser = new MdzStreamParser();
 * parser.feed('hello **bold');
 * parser.take_opcodes(); // => open Paragraph, text "hello ", open Bold, text "bold"
 * parser.feed('** world');
 * parser.take_opcodes(); // => close Bold, text " world"
 * parser.finish();
 * parser.take_opcodes(); // => close Paragraph
 * ```
 *
 * @module
 */

import type { MdzOpcode } from './mdz_opcodes.ts';
import {
	BACKTICK,
	ASTERISK,
	UNDERSCORE,
	TILDE,
	NEWLINE,
	HYPHEN,
	HASH,
	MAX_NESTING_DEPTH,
	PIPE,
	LEFT_ANGLE,
	RIGHT_ANGLE,
	SLASH,
	LEFT_BRACKET,
	RIGHT_BRACKET,
	H_LOWER,
	H_UPPER,
	PERIOD,
	SPACE,
	ZERO,
	NINE,
	is_word_char,
	is_line_whitespace,
	mdz_match_blockquote_prefix,
	mdz_blockquote_line_has_content,
	mdz_blockquote_strip_width,
	mdz_remap_segments,
	mdz_remap_segments_end
} from './mdz_helpers.ts';
import {
	type MdzStreamParserState,
	type TryResult,
	accumulate_text,
	alloc_id,
	close_all_list_levels,
	close_codeblock_at_eof,
	close_heading,
	close_paragraph,
	create_state,
	emit,
	extend_line_start_hold,
	find_open,
	flush_text,
	handle_paragraph_break,
	hold_line_start,
	hold_marker,
	offset,
	pop_stack_entry,
	push_stack_entry,
	revert_failed_close
} from './mdz_stream_parser_state.ts';
import {
	process_codeblock,
	process_codeblock_forced,
	process_codeblock_in_item,
	try_codeblock_open,
	try_heading,
	try_hr
} from './mdz_stream_parser_block.ts';
import { process_list_line, try_list_start } from './mdz_stream_parser_list.ts';
import { close_table, process_table_line, try_table_start } from './mdz_stream_parser_table.ts';
import {
	check_close_boundary,
	close_delimiter,
	process_code_content,
	try_code,
	try_double_delimiter,
	try_italic
} from './mdz_stream_parser_inline.ts';
import {
	try_close_tag,
	try_complete_link,
	try_link_open,
	try_tag_open
} from './mdz_stream_parser_link.ts';
import {
	complete_pending_url,
	process_url_content,
	start_speculative_url,
	try_auto_path_relative,
	try_auto_url_forced
} from './mdz_stream_parser_url.ts';
import { consume_delimiter_as_text, consume_text_run } from './mdz_stream_parser_text.ts';

/**
 * An incremental mdz parser. Call `feed` with each chunk and `take_opcodes` to get what it
 * produced. At the end of the input call `finish`, and then `take_opcodes` once more. An instance
 * parses one stream: after `finish`, start again with a new parser and a new consumer.
 *
 * How the input is chunked changes the opcodes: where text is split, and which spans open and
 * revert. They usually build the tree that `mdz_parse` gives. These are the known kinds of
 * exception, and the list may not be whole. Most come from having to decide before the rest of
 * the input arrives.
 *
 * - A block line inside a span that closes later: `**a\n# h\nb**`.
 * - Emphasis, links, and tags that overlap without nesting: `**[a** b](/u)`.
 * - Link text holding brackets that aren't a link: `[[1]](/u)`.
 * - Emphasis around a tag, inside a tag of the same name: `<b>_x <b>y</b> z_</b>`.
 * - Spans and links after a backtick with no closer on its line.
 * - Code that holds the delimiter of an unclosed span before it, in some chunkings.
 * - A `[text](url)` link or a tag that is still held when the input ends, as in `| [x](/u) |`.
 * - Links and tags after enough unclosed tags or `[` to reach `MAX_NESTING_DEPTH`.
 */
export class MdzStreamParser {
	#state: MdzStreamParserState = create_state();

	/**
	 * Parse the next chunk. The input can be split anywhere, and the end of a chunk can be held
	 * until a later one decides what it is.
	 */
	feed(chunk: string): void {
		feed_state(this.#state, chunk);
	}

	/**
	 * Signal the end of the input. This decides whatever was held, reverts unclosed spans, and
	 * closes open blocks. The opcodes for that are in the next `take_opcodes`.
	 */
	finish(): void {
		finish_state(this.#state);
	}

	/**
	 * Take the opcodes produced since the last call. The parser keeps no reference to the array.
	 */
	take_opcodes(): Array<MdzOpcode> {
		const ops = this.#state.opcodes;
		this.#state.opcodes = [];
		return ops;
	}
}

// -- Drive functions --
// The bodies of `feed`/`finish` as free functions over the state, so the
// blockquote machinery can drive its nested inner parser through the same
// code paths (nested parsing is recursive, which keeps these and
// `process_loop` in one module).

/** Feed a chunk to a parser state — the body of `MdzStreamParser#feed`. */
const feed_state = (state: MdzStreamParserState, chunk: string): void => {
	if (extend_line_start_hold(state, chunk)) return;
	state.line_start_hold = null;
	state.buffer += chunk;
	process_loop(state, false);
	// flush any accumulated text so the renderer shows it immediately
	flush_text(state);
	// drain processed bytes from the buffer
	if (state.pos > 0) {
		state.base_offset += state.pos;
		state.buffer = state.buffer.slice(state.pos);
		state.pos = 0;
	}
};

/** Resolve all pending state at end of input — the body of `MdzStreamParser#finish`. */
const finish_state = (state: MdzStreamParserState): void => {
	// process any remaining buffer — `forced=true` treats ambiguous trailing
	// bytes as concrete content rather than waiting for more input
	if (state.buffer.length > 0) {
		process_loop(state, true);
	}
	// close an open table, top-level or in an item: a table that runs to the
	// end of the input is still open here
	if (state.table) {
		close_table(state);
	}
	// close an open blockquote — finishes its nested inner document (an
	// unclosed fence inside ends at the quote's EOF, which is this) and
	// cascades recursively through deeper quotes
	if (state.blockquote) {
		finish_blockquote(state);
	}
	// finalize pending URL if any (text-first auto-links)
	if (state.pending_url !== null) {
		flush_text(state);
		complete_pending_url(state);
	}
	flush_text(state);
	// close heading if open — internally reverts its inner optimistic stack
	if (state.in_heading) {
		close_heading(state);
	}
	// close paragraph if open (a top-level paragraph or a list item's
	// Paragraph block child) — internally trims trailing \n, reverts its
	// inner optimistic stack, then pops
	close_paragraph(state);
	// close codeblock if open — raw mode is absolute, so an unclosed fence
	// consumed to EOF and gets a plain close (top-level trims trailing \n)
	if (state.codeblock) {
		close_codeblock_at_eof(state);
	}
	// EOF ends any open list: seal the item run, close items and lists
	close_all_list_levels(state);
};

// -- Blockquotes (see `MdzBlockquoteState`) --

/**
 * Open a blockquote at `state.pos` (the validated prefix's first `>`).
 * `item_indent` is -1 for top-level quotes or the attach item's marker
 * indent for in-item quotes (block children of a list item).
 */
const open_blockquote = (state: MdzStreamParserState, item_indent: number): void => {
	const id = alloc_id(state);
	const start = offset(state);
	emit(state, { type: 'open', id, node_type: 'Blockquote', start });
	push_stack_entry(state, id, 'Blockquote', start);
	const inner = create_state(state.block_depth + 1);
	inner.next_id = state.next_id;
	const strip = state.pos + mdz_blockquote_strip_width(state.buffer, state.pos);
	state.blockquote = {
		id,
		inner,
		segments: [{ inner_start: 0, source_start: offset(state, strip) }],
		inner_len: 0,
		text_inner_ends: new Map(),
		item_indent
	};
	state.pos = strip;
	state.prev_char = SPACE;
	state.active_text_id = null;
};

/** Feed a slice of quote content to the inner document and forward its opcodes. */
const feed_blockquote_inner = (state: MdzStreamParserState, chunk: string): void => {
	const blockquote = state.blockquote!;
	feed_state(blockquote.inner, chunk);
	blockquote.inner_len += chunk.length;
	forward_inner_opcodes(state);
};

/**
 * Remap an inner-document `[start, end)` range to source offsets, the end
 * end-exclusive (`mdz_remap_segments_end`) — an empty range stays empty.
 */
const remap_range = (
	segments: Array<{ inner_start: number; source_start: number }>,
	op: { start: number; end: number }
): void => {
	const inner_start = op.start;
	op.start = mdz_remap_segments(segments, inner_start);
	op.end = op.end === inner_start ? op.start : mdz_remap_segments_end(segments, op.end);
};

/**
 * Drains the inner document's opcodes into this state's, with their offsets, those of attributes
 * included, mapped to this state's. An `append_text` always gets an explicit `end`.
 */
const forward_inner_opcodes = (state: MdzStreamParserState): void => {
	const blockquote = state.blockquote!;
	const ops = blockquote.inner.opcodes;
	if (ops.length === 0) return;
	blockquote.inner.opcodes = [];
	const { segments, text_inner_ends } = blockquote;
	for (const op of ops) {
		switch (op.type) {
			case 'open':
				op.start = mdz_remap_segments(segments, op.start);
				if (op.attributes) {
					for (const attribute of op.attributes) remap_range(segments, attribute);
				}
				break;
			case 'revert':
				op.start = mdz_remap_segments(segments, op.start);
				break;
			case 'close':
				op.end = mdz_remap_segments_end(segments, op.end);
				break;
			case 'text':
				text_inner_ends.set(op.id, op.end);
				remap_range(segments, op);
				break;
			case 'append_text': {
				const inner_end = op.end ?? text_inner_ends.get(op.id)! + op.content.length;
				text_inner_ends.set(op.id, inner_end);
				op.end = mdz_remap_segments_end(segments, inner_end);
				break;
			}
			case 'trim_text': {
				const inner_end = text_inner_ends.get(op.id);
				if (inner_end !== undefined) text_inner_ends.set(op.id, inner_end - op.count);
				break;
			}
			case 'void':
			case 'wrap':
				remap_range(segments, op);
				break;
		}
		emit(state, op);
	}
};

/**
 * Closes the open blockquote. The inner document finishes first, which closes whatever is open in
 * it, and this state takes back the id count.
 */
const finish_blockquote = (state: MdzStreamParserState): void => {
	const blockquote = state.blockquote!;
	finish_state(blockquote.inner);
	forward_inner_opcodes(state);
	state.next_id = blockquote.inner.next_id;
	state.blockquote = null;
	const entry = pop_stack_entry(state);
	emit(state, { type: 'close', id: entry.id, end: offset(state) });
	state.active_text_id = null;
};

/**
 * Tries to open a blockquote at a column-0 `>`, which interrupts an open paragraph. The line needs
 * content after the prefix, so a bare `>` never opens one. At `MAX_NESTING_DEPTH` none does.
 */
const try_blockquote_start = (state: MdzStreamParserState, forced: boolean): TryResult => {
	if (state.block_depth >= MAX_NESTING_DEPTH) return 'not_match';
	const prefix = mdz_match_blockquote_prefix(state.buffer, state.pos, forced);
	if (prefix === null) return 'not_match';
	const has_content =
		prefix === 'pending'
			? prefix
			: mdz_blockquote_line_has_content(state.buffer, prefix.content_start, forced);
	if (has_content === 'pending') {
		hold_line_start(state);
		return 'need_more';
	}
	if (!has_content) return 'not_match';
	flush_text(state);
	close_paragraph(state);
	open_blockquote(state, -1);
	return 'consumed';
};

/**
 * Processes input while a quote is open. The rest of the current line goes to the inner document.
 * At its newline, the next line continues the quote if it has a prefix, and otherwise ends it.
 * Returns `false` to hold until that is known.
 */
const process_blockquote = (state: MdzStreamParserState, forced: boolean): boolean => {
	const blockquote = state.blockquote!;
	const { buffer } = state;
	// mid-line: feed content through to the line's newline (or buffer end —
	// content streams as it arrives; `pos` is the fed watermark)
	if (state.pos < buffer.length && buffer.charCodeAt(state.pos) !== NEWLINE) {
		let i = state.pos;
		while (i < buffer.length && buffer.charCodeAt(i) !== NEWLINE) {
			i++;
		}
		feed_blockquote_inner(state, buffer.slice(state.pos, i));
		state.pos = i;
	}
	if (state.pos >= buffer.length) return true; // everything fed; more may arrive

	// at the line's newline: the next line decides continue-vs-end before the
	// held newline feeds (it joins the inner document either way — quote lines
	// are newline-terminated — but a continuation also needs its strip point)
	const nl_pos = state.pos;
	const line_start = nl_pos + 1;
	let first = line_start;
	if (blockquote.item_indent >= 0) {
		while (first < buffer.length && is_line_whitespace(buffer.charCodeAt(first))) {
			first++;
		}
	}
	if (first >= buffer.length && !forced) {
		// unresolved line — hold. In an item more indent keeps it so, at column 0 it doesn't
		if (blockquote.item_indent >= 0) hold_line_start(state);
		return false;
	}
	const indent = first - line_start;
	if (
		first < buffer.length &&
		buffer.charCodeAt(first) === RIGHT_ANGLE &&
		(blockquote.item_indent < 0 ? indent === 0 : indent > blockquote.item_indent)
	) {
		const prefix = mdz_match_blockquote_prefix(buffer, first, forced);
		if (prefix === 'pending') {
			// a space after the one that can end a prefix decides it, unlike more of the
			// whitespace that began with a tab
			const last = buffer.charCodeAt(buffer.length - 1);
			const in_blank =
				is_line_whitespace(last) &&
				!(last === SPACE && buffer.charCodeAt(buffer.length - 2) === RIGHT_ANGLE);
			hold_line_start(state, !in_blank);
			return false;
		}
		if (prefix !== null) {
			// the quote continues: feed the held newline, then resume past the
			// stripped prefix level (a bare prefix line contributes only its
			// newline — the next iteration classifies again from there)
			feed_blockquote_inner(state, '\n');
			const strip = first + mdz_blockquote_strip_width(buffer, first);
			blockquote.segments.push({
				inner_start: blockquote.inner_len,
				source_start: offset(state, strip)
			});
			state.pos = strip;
			state.column = strip - line_start;
			state.prev_char = NEWLINE;
			return true;
		}
	}
	// the line doesn't continue the quote — it ends here. The last quote
	// line's newline joins the inner document; the ending line re-dispatches
	// outside: the list classifier owns it inside an open list (blank
	// containment, markers, list end), the main loop otherwise.
	feed_blockquote_inner(state, '\n');
	finish_blockquote(state);
	if (state.list_levels.length === 0) {
		state.pos = line_start;
		state.column = 0;
		state.prev_char = NEWLINE;
		state.skip_blank_lines = true;
	}
	return true;
};

// -- Processing loop --

/**
 * Drops newlines and whitespace-only lines, while `skip_blank_lines` is set. A line with content
 * clears the flag, and its leading whitespace stays in the text. Returns `false` to hold when the
 * buffer ends in a line that is only whitespace so far.
 */
const skip_blank_region = (state: MdzStreamParserState, forced: boolean): boolean => {
	while (state.pos < state.buffer.length) {
		const char_code = state.buffer.charCodeAt(state.pos);
		if (char_code === NEWLINE) {
			state.pos++;
			state.column = 0;
			state.prev_char = NEWLINE;
			continue;
		}
		if (!is_line_whitespace(char_code)) {
			state.skip_blank_lines = false;
			return true;
		}
		// whitespace at line start — blank only if the rest of the line is whitespace
		let i = state.pos;
		while (i < state.buffer.length && is_line_whitespace(state.buffer.charCodeAt(i))) {
			i++;
		}
		if (i >= state.buffer.length) {
			if (forced) {
				// trailing whitespace-only line at EOF
				state.pos = i;
				return true;
			}
			hold_line_start(state);
			return false; // partial line — need more input to classify it
		}
		if (state.buffer.charCodeAt(i) !== NEWLINE) {
			// line has content — its leading whitespace is text
			state.skip_blank_lines = false;
			return true;
		}
		state.pos = i; // blank line — newline consumed next iteration
	}
	return true; // consumed everything; flag stays set for the next chunk
};

/** Parses as much of the buffer as can be decided, or all of it when `forced`. */
const process_loop = (state: MdzStreamParserState, forced: boolean): void => {
	while (state.pos < state.buffer.length) {
		// absorb the blank region at start of input or after a block boundary
		// (paragraph break, heading/HR/codeblock close in this or a prior chunk)
		if (state.skip_blank_lines) {
			if (!skip_blank_region(state, forced)) return; // need more input
			continue;
		}
		// open blockquote — all input routes through the quote (prefix
		// classification + nested-parser feeding) until a line breaks it
		if (state.blockquote) {
			if (!process_blockquote(state, forced)) return; // need more input
			continue;
		}
		// codeblock mode — in-item fences (`fence_indent > 0`) stream complete
		// lines with per-line indent stripping; top-level fences keep the raw
		// char-walk fast path
		if (state.codeblock) {
			if (state.codeblock.fence_indent > 0) {
				if (!process_codeblock_in_item(state, forced)) return; // need more input
				continue;
			}
			if (forced) {
				// consumes to the buffer end by construction — content runs to
				// EOF, or an EOF-terminated closer ends the block (see
				// `process_codeblock_forced`) — so nothing is left to process
				process_codeblock_forced(state);
				return;
			}
			if (!process_codeblock(state)) return; // need more input
			continue;
		}

		// optimistic inline code mode — raw scanning for close/revert
		if (state.in_code) {
			process_code_content(state);
			continue;
		}

		// text-first URL/path scanning mode
		if (state.pending_url !== null) {
			process_url_content(state, forced);
			continue;
		}

		// open table — each line is a body row or ends the table
		if (state.table) {
			if (!process_table_line(state, forced)) return; // need more input
			continue;
		}

		const char_code = state.buffer.charCodeAt(state.pos);

		// newline handling
		if (char_code === NEWLINE) {
			if (state.in_heading) {
				// newline ends heading; trailing blanks absorb at the loop top
				flush_text(state);
				close_heading(state);
				state.pos++;
				state.skip_blank_lines = true;
				state.column = 0;
				state.prev_char = NEWLINE;
				continue;
			}
			// inside an open list, every line classifies through the list line
			// classifier (continuation / marker / blank containment / list end);
			// a deeper quote-opener line signals back so the quote opens here,
			// or past the nesting cap its `>` opens a paragraph as text
			if (state.list_levels.length > 0) {
				const r = process_list_line(state, forced);
				if (r === 'blockquote') {
					open_blockquote(state, state.list_levels[state.list_levels.length - 1]!.indent);
					continue;
				}
				if (!r) return; // need more input
				continue;
			}
			// scan past line whitespace: a following blank line is a paragraph break
			let after = state.pos + 1;
			while (after < state.buffer.length && is_line_whitespace(state.buffer.charCodeAt(after))) {
				after++;
			}
			if (after >= state.buffer.length && !forced) {
				// hold trailing `\n` + whitespace — could become a blank line
				hold_line_start(state);
				return;
			}
			if (after < state.buffer.length && state.buffer.charCodeAt(after) === NEWLINE) {
				handle_paragraph_break(state);
				continue;
			}
			// single newline: accumulate as text (any scanned whitespace is the
			// next line's leading content and accumulates via the normal text path)
			accumulate_text(state, '\n', offset(state));
			state.pos++;
			state.column = 0;
			state.prev_char = NEWLINE;
			continue;
		}

		// block elements at column 0
		if (state.column === 0 && !state.in_heading) {
			if (char_code === HASH) {
				const r = try_heading(state);
				if (r === 'consumed') continue;
				if (!forced && r === 'need_more') {
					hold_marker(state);
					return;
				}
			} else if (char_code === HYPHEN) {
				const r = try_hr(state, forced);
				if (r === 'consumed') continue;
				if (!forced && r === 'need_more') {
					hold_marker(state);
					return;
				}
				// not an HR — could start an unordered list
				const lr = try_list_start(state, forced);
				if (lr === 'consumed') continue;
				if (!forced && lr === 'need_more') {
					hold_marker(state);
					return;
				}
			} else if (char_code === BACKTICK) {
				const r = try_codeblock_open(state);
				if (r === 'consumed') continue;
				if (!forced && r === 'need_more') return;
			} else if (char_code >= ZERO && char_code <= NINE) {
				const r = try_list_start(state, forced);
				if (r === 'consumed') continue;
				if (!forced && r === 'need_more') {
					hold_marker(state);
					return;
				}
			} else if (char_code === RIGHT_ANGLE) {
				const r = try_blockquote_start(state, forced);
				if (r === 'consumed') continue;
				if (!forced && r === 'need_more') return;
			} else if (char_code === PIPE) {
				const r = try_table_start(state, forced);
				if (r === 'consumed') continue;
				if (!forced && r === 'need_more') return;
			}
		}

		// inline processing
		if (!process_inline(state, forced)) return; // need more input
	}
};

// -- Inline processing --

/**
 * Processes one inline element, or returns `false` to hold, which it never does when `forced`.
 *
 * When `forced`, emphasis and code open only if their closer is in the buffer. A `[text](url)` link
 * or a tag doesn't open at all, so one that was held to the end of the input stays text. Auto-links
 * still open.
 */
const process_inline = (state: MdzStreamParserState, forced: boolean): boolean => {
	const char_code = state.buffer.charCodeAt(state.pos);

	// check for closing delimiters first (if matching open exists)
	if (char_code === ASTERISK || char_code === TILDE) {
		if (
			state.pos + 1 < state.buffer.length &&
			state.buffer.charCodeAt(state.pos + 1) === char_code
		) {
			const node_type = char_code === ASTERISK ? 'Bold' : 'Strikethrough';
			const delimiter = char_code === ASTERISK ? '**' : '~~';
			const open_idx = find_open(state, node_type);
			if (open_idx !== -1) {
				// hold: the char after a potential closer decides its boundary
				if (!forced && state.pos + 2 >= state.buffer.length) return false;
				if (check_close_boundary(state, delimiter)) {
					return close_delimiter(state, open_idx);
				}
				// failed closer — same handling as italic below
				revert_failed_close(state, open_idx);
			}
			return try_double_delimiter(state, delimiter, node_type, forced);
		}

		if (!forced) {
			// could be start of the doubled delimiter — need next char to decide
			if (state.pos + 1 >= state.buffer.length) return false; // hold for next chunk
			// single char is text (next char doesn't double it)
			consume_delimiter_as_text(state, char_code === ASTERISK ? '*' : '~');
			return true;
		}
		// forced with a lone delimiter char: falls through to the text handler
	}

	if (char_code === UNDERSCORE) {
		const open_idx = find_open(state, 'Italic');
		if (open_idx !== -1) {
			// hold: the char after a potential closer decides its boundary
			if (!forced && state.pos + 1 >= state.buffer.length) return false;
			if (check_close_boundary(state, '_')) {
				return close_delimiter(state, open_idx);
			}
			// failed closer: the one-shot parse greedy-rejects the opener at
			// the first invalid closer, so the optimistic open is known wrong
			revert_failed_close(state, open_idx);
			// fall through: this same delimiter may be a fresh opener, matching
			// the one-shot parse, which continues after the rejected opener
		}
		return try_italic(state, forced);
	}

	if (char_code === BACKTICK) {
		return try_code(state, forced);
	}

	if (char_code === LEFT_BRACKET && !forced) {
		return try_link_open(state);
	}

	if (char_code === RIGHT_BRACKET && !forced) {
		const link_idx = find_open(state, 'Link');
		if (link_idx !== -1) {
			return try_complete_link(state, link_idx);
		}
		// no open link — treat as text
		consume_delimiter_as_text(state, ']');
		return true;
	}

	if (char_code === LEFT_ANGLE) {
		// closing tags are handled even in forced mode
		if (state.pos + 1 < state.buffer.length && state.buffer.charCodeAt(state.pos + 1) === SLASH) {
			const result = try_close_tag(state);
			if (result === 'consumed') return true;
			// in forced mode, need_more falls through to text
			if (!forced && result === 'need_more') return false;
			// not_match — fall through
		}
		if (!forced) {
			const tag_result = try_tag_open(state);
			if (tag_result === 'consumed') return true;
			if (tag_result === 'need_more') return false;
			// not_match — fall through
		}
		// not a valid tag — fall through to text
	}

	// auto-detected URLs (text-first speculative prefix matching).
	// Fires on `h` and `H` — scheme matching is case-insensitive (RFC 3986).
	if (char_code === H_LOWER || char_code === H_UPPER) {
		if (forced) {
			const result = try_auto_url_forced(state);
			if (result === 'consumed') return true;
			if (result === 'need_more') return false;
		} else if (state.prev_char === -1 || !is_word_char(state.prev_char)) {
			// word boundary — start speculative URL prefix matching
			start_speculative_url(state);
			return true;
		}
	}

	// auto-detected relative paths
	if (char_code === PERIOD) {
		const result = try_auto_path_relative(state, forced);
		if (result === 'consumed') return true;
		if (result === 'need_more') return false;
	}

	// plain text
	consume_text_run(state);
	return true;
};
