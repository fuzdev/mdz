/**
 * Constants and helpers shared by the synchronous parser, the streaming parser, and the
 * renderers. A rule they must agree on is written once, here.
 *
 * @module
 */

import { DEV } from 'esm-env';
import type { Component } from 'svelte';

import type {
	MdzAttribute,
	MdzNode,
	MdzNodeText,
	MdzNodeComponent,
	MdzNodeElement,
	MdzTableAlign
} from './mdz.ts';
import type { MdzComponentConfig, MdzComponentProps } from './mdz_contexts.ts';

// Character codes
/** @nodocs */
export const BACKTICK = 96; // `
/** @nodocs */
export const ASTERISK = 42; // *
/** @nodocs */
export const UNDERSCORE = 95; // _
/** @nodocs */
export const TILDE = 126; // ~
/** @nodocs */
export const NEWLINE = 10; // \n
/** @nodocs */
export const HYPHEN = 45; // -
/** @nodocs */
export const HASH = 35; // #
/** @nodocs */
export const SPACE = 32; // (space)
/** @nodocs */
export const TAB = 9; // \t
/** @nodocs */
export const CARRIAGE_RETURN = 13; // \r
/** @nodocs */
export const LEFT_ANGLE = 60; // <
/** @nodocs */
export const RIGHT_ANGLE = 62; // >
/** @nodocs */
export const SLASH = 47; // /
/** @nodocs */
export const LEFT_BRACKET = 91; // [
/** @nodocs */
export const RIGHT_BRACKET = 93; // ]
/** @nodocs */
export const LEFT_PAREN = 40; // (
/** @nodocs */
export const RIGHT_PAREN = 41; // )
/** @nodocs */
export const COLON = 58; // :
/** @nodocs */
export const PIPE = 124; // |
/** @nodocs */
export const BACKSLASH = 92; // \
/** @nodocs */
export const PERIOD = 46; // .
/** @nodocs */
export const COMMA = 44; // ,
/** @nodocs */
export const SEMICOLON = 59; // ;
/** @nodocs */
export const EXCLAMATION = 33; // !
/** @nodocs */
export const QUESTION = 63; // ?
// RFC 3986 URI characters
/** @nodocs */
export const DOLLAR = 36; // $
/** @nodocs */
export const PERCENT = 37; // %
/** @nodocs */
export const AMPERSAND = 38; // &
/** @nodocs */
export const APOSTROPHE = 39; // '
/** @nodocs */
export const DOUBLE_QUOTE = 34; // "
/** @nodocs */
export const PLUS = 43; // +
/** @nodocs */
export const EQUALS = 61; // =
/** @nodocs */
export const AT = 64; // @
// Character ranges
/** @nodocs */
export const A_UPPER = 65; // A
/** @nodocs */
export const Z_UPPER = 90; // Z
/** @nodocs */
export const A_LOWER = 97; // a
/** @nodocs */
export const Z_LOWER = 122; // z
/** @nodocs */
export const ZERO = 48; // 0
/** @nodocs */
export const ONE = 49; // 1
/** @nodocs */
export const NINE = 57; // 9
// mdz specification constants
/** @nodocs */
export const HR_HYPHEN_COUNT = 3; // Horizontal rule requires exactly 3 hyphens
/** @nodocs */
export const MIN_CODEBLOCK_BACKTICKS = 3; // Code blocks require minimum 3 backticks
/** @nodocs */
export const MAX_LIST_NUMBER_DIGITS = 9; // Ordered list markers cap at 9 digits (CommonMark's cap)
/** @nodocs */
export const MAX_HEADING_LEVEL = 6; // Headings support levels 1-6
/**
 * How deep content can nest: one budget for blockquotes, list levels, links, and tags together. With
 * this many open around it, a further `>`, list marker, `[`, or `<tag>` is literal text in both
 * parsers. In a list item, a line with such a `>` or marker starts a paragraph.
 *
 * The cap is there for the renderers, which recurse: far shallower content than the parsers can take
 * overflows the stack of a browser that mounts it. It also keeps failed links and tags linear in the
 * input, with the lexer's failure memos. Delimiters like `**` aren't counted: the first closer wins,
 * so one kind can't nest in itself.
 *
 * The parsers can disagree once unclosed tags or `[` use up the budget. The streaming parser still
 * counts them as open, so a later tag or link is literal text there. The lexer rejects
 * a tag with no closer up front and gives back what a failed link used, so it can open the later one.
 *
 * @nodocs
 */
export const MAX_NESTING_DEPTH = 32;
/** @nodocs */
export const HTTPS_PREFIX_LENGTH = 8; // Length of "https://"
/** @nodocs */
export const HTTP_PREFIX_LENGTH = 7; // Length of "http://"
/** @nodocs */
export const H_LOWER = 104; // h
/** @nodocs */
export const H_UPPER = 72; // H

/**
 * Whether a char code is a space, a tab, or `\r`. A line of only these is blank. Including `\r`
 * is all the CRLF handling mdz has: elsewhere the `\r` stays in the text.
 *
 * @nodocs
 */
export const is_line_whitespace = (char_code: number): boolean =>
	char_code === SPACE || char_code === TAB || char_code === CARRIAGE_RETURN;

/**
 * Whether `text` has a character that isn't ASCII whitespace. The parsers drop a paragraph that
 * has none. Unicode whitespace like a no-break space is content, which `/\S/` and `trim()`
 * would get wrong.
 *
 * @nodocs
 */
export const has_non_whitespace = (text: string): boolean => {
	for (let i = 0; i < text.length; i++) {
		const c = text.charCodeAt(i);
		// 0x09=tab, 0x0a=LF, 0x0b=VT, 0x0c=FF, 0x0d=CR, 0x20=space
		if (c !== 0x20 && (c < 0x09 || c > 0x0d)) return true;
	}
	return false;
};

/**
 * A matched blockquote prefix: a run of `>` markers, tight (`>>`) or separated by single spaces
 * (`> >`), ended by one space or by the end of the line.
 *
 * @nodocs
 */
export interface MdzBlockquotePrefix {
	/** Count of `>` markers. */
	depth: number;
	/**
	 * Index just past the prefix: after its ending space, or after the last `>` when there is
	 * none.
	 */
	content_start: number;
}

/**
 * Matches a blockquote prefix at `i`, the position of a `>`, or returns `null` when the line
 * has no valid one.
 *
 * A `>` followed by anything but another marker, a space, or the line's end (after any trailing
 * whitespace) is content, so `>a`, `>>x`, and a `>` before a tab and text have no prefix. The
 * space before such a `>` ends the prefix instead: `> >x` has depth 1 and content `>x`.
 *
 * @param forced - whether `text` is complete. When `false`, a match that more input could
 *   change returns `'pending'`
 *
 * @nodocs
 */
export const mdz_match_blockquote_prefix = (
	text: string,
	i: number,
	forced: boolean
): MdzBlockquotePrefix | 'pending' | null => {
	let depth = 0;
	let pos = i;
	while (true) {
		// only reachable at entry — separators are consumed only when a `>` follows
		if (text.charCodeAt(pos) !== RIGHT_ANGLE) return null;
		depth++;
		pos++;
		if (pos >= text.length) {
			return forced ? { depth, content_start: pos } : 'pending';
		}
		const c = text.charCodeAt(pos);
		if (c === RIGHT_ANGLE) continue; // tight run
		if (c === SPACE) {
			if (pos + 1 >= text.length) {
				// could be a separator (next chunk starts with `>`) or the terminator
				return forced ? { depth, content_start: pos + 1 } : 'pending';
			}
			if (text.charCodeAt(pos + 1) === RIGHT_ANGLE) {
				pos++; // separator — continue the run at the next `>`
				continue;
			}
			return { depth, content_start: pos + 1 }; // terminating space
		}
		if (c === NEWLINE) {
			return { depth, content_start: pos }; // bare prefix line
		}
		if (is_line_whitespace(c)) {
			// tab/CR is not the marker space — valid only as tolerated trailing
			// whitespace on a bare prefix line
			let j = pos;
			while (j < text.length && is_line_whitespace(text.charCodeAt(j))) {
				j++;
			}
			if (j >= text.length) {
				return forced ? { depth, content_start: pos } : 'pending';
			}
			if (text.charCodeAt(j) === NEWLINE) {
				return { depth, content_start: pos };
			}
			// trailing content after non-space whitespace — fall through to backtrack
		}
		// invalid char directly after a `>`: this `>` is content; the separator
		// space before it (if any) re-serves as the terminator
		if (depth >= 2 && text.charCodeAt(pos - 2) === SPACE) {
			return { depth: depth - 1, content_start: pos - 1 };
		}
		return null;
	}
};

/**
 * Whether a quote line has anything but line whitespace after its prefix. A line without can't
 * start a quote. Returns `'pending'` when `text` ends first and `forced` is `false`.
 *
 * @nodocs
 */
export const mdz_blockquote_line_has_content = (
	text: string,
	content_start: number,
	forced: boolean
): boolean | 'pending' => {
	let i = content_start;
	while (i < text.length && is_line_whitespace(text.charCodeAt(i))) {
		i++;
	}
	if (i >= text.length) return forced ? false : 'pending';
	return text.charCodeAt(i) !== NEWLINE;
};

/**
 * The width of one quote level at `i`, the position of a `>`: the marker and the space after
 * it, if any. A deeper prefix stays for the nested document to parse, so `>> a` strips to
 * `> a`.
 *
 * @nodocs
 */
export const mdz_blockquote_strip_width = (text: string, i: number): number =>
	i + 1 < text.length && text.charCodeAt(i + 1) === SPACE ? 2 : 1;

/**
 * Maps a position in a blockquote's stripped inner document to its source offset.
 *
 * @param segments - one for each quote line, in order. Each covers the line's content and its
 *   newline, which are contiguous in both documents
 *
 * @nodocs
 */
export const mdz_remap_segments = (
	segments: Array<{ inner_start: number; source_start: number }>,
	p: number
): number => {
	let lo = 0;
	let hi = segments.length - 1;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (segments[mid]!.inner_start <= p) {
			lo = mid;
		} else {
			hi = mid - 1;
		}
	}
	const seg = segments[lo]!;
	return seg.source_start + (p - seg.inner_start);
};

/**
 * `mdz_remap_segments` for an exclusive end. An end on a segment boundary belongs to the line
 * it closes, and mapping it directly would put it past the next line's prefix. So this maps the
 * last included char and steps past it.
 *
 * @nodocs
 */
export const mdz_remap_segments_end = (
	segments: Array<{ inner_start: number; source_start: number }>,
	p: number
): number => (p > 0 ? mdz_remap_segments(segments, p - 1) + 1 : mdz_remap_segments(segments, p));

// -- Table helpers --

/** Trims line whitespace from both ends of a `[start, end)` span. */
const trim_table_cell = (
	text: string,
	start: number,
	end: number
): { start: number; end: number } => {
	let s = start;
	let e = end;
	while (s < e && is_line_whitespace(text.charCodeAt(s))) s++;
	while (e > s && is_line_whitespace(text.charCodeAt(e - 1))) e--;
	return { start: s, end: e };
};

/**
 * Splits the line `[line_start, line_end)` into the trimmed spans of its cells, or returns
 * `null` when it isn't a table row. A row starts with `|` and ends with a second one, with only
 * whitespace after it.
 *
 * Two kinds of `|` don't split: one inside an inline code span, and an escaped `\|`. The escape
 * stays in the span, for the inline tokenizer to replace.
 *
 * @nodocs
 */
export const mdz_split_table_row = (
	text: string,
	line_start: number,
	line_end: number
): Array<{ start: number; end: number }> | null => {
	if (line_start >= line_end || text.charCodeAt(line_start) !== PIPE) return null;
	const cells: Array<{ start: number; end: number }> = [];
	let i = line_start + 1; // past the leading pipe
	let cell_start = i;
	while (i < line_end) {
		const char_code = text.charCodeAt(i);
		if (char_code === BACKTICK) {
			// inline-code span: skip to the matching backtick; unclosed → literal
			let close = -1;
			for (let k = i + 1; k < line_end; k++) {
				if (text.charCodeAt(k) === BACKTICK) {
					close = k;
					break;
				}
			}
			if (close === -1) {
				i++;
			} else {
				i = close + 1;
			}
			continue;
		}
		if (char_code === BACKSLASH) {
			// `\|` is a literal pipe, never a delimiter
			i += i + 1 < line_end && text.charCodeAt(i + 1) === PIPE ? 2 : 1;
			continue;
		}
		if (char_code === PIPE) {
			cells.push(trim_table_cell(text, cell_start, i));
			i++;
			cell_start = i;
			continue;
		}
		i++;
	}
	// the trailing pipe is required: only whitespace may follow the last one
	for (let k = cell_start; k < line_end; k++) {
		if (!is_line_whitespace(text.charCodeAt(k))) return null;
	}
	if (cells.length === 0) return null;
	return cells;
};

/**
 * The alignment of a trimmed delimiter cell `[start, end)`, or `false` when it isn't a valid
 * one.
 */
const table_delimiter_align = (text: string, start: number, end: number): MdzTableAlign | false => {
	let i = start;
	let j = end;
	if (i >= j) return false;
	const left = text.charCodeAt(i) === COLON;
	if (left) i++;
	const right = j > i && text.charCodeAt(j - 1) === COLON;
	if (right) j--;
	if (i >= j) return false; // needs at least one dash
	for (let k = i; k < j; k++) {
		if (text.charCodeAt(k) !== HYPHEN) return false;
	}
	return left && right ? 'center' : left ? 'left' : right ? 'right' : null;
};

/**
 * Parses a table's delimiter row (`| --- | :-: | ---: |`) to the alignment of each column, or
 * returns `null` when the line isn't one. A cell is one or more `-` with an optional `:` on
 * either side.
 *
 * @nodocs
 */
export const mdz_parse_table_delimiter = (
	text: string,
	line_start: number,
	line_end: number
): Array<MdzTableAlign> | null => {
	const cells = mdz_split_table_row(text, line_start, line_end);
	if (cells === null) return null;
	const align: Array<MdzTableAlign> = [];
	for (const cell of cells) {
		const a = table_delimiter_align(text, cell.start, cell.end);
		if (a === false) return null;
		align.push(a);
	}
	return align;
};

/**
 * Lowercases an ASCII letter's char code. Other codes pass through.
 *
 * @nodocs
 */
export const ascii_to_lower = (char_code: number): number =>
	char_code >= A_UPPER && char_code <= Z_UPPER ? char_code + 32 : char_code;

/**
 * The length of the `https://` or `http://` prefix at `pos`, or 0 when there is none. The match
 * ignores case, since schemes do (RFC 3986 §3.1) and mobile keyboards capitalize the start of a
 * sentence.
 *
 * @nodocs
 */
export const match_url_prefix_case_insensitive = (s: string, pos: number): 0 | 7 | 8 => {
	if (pos + HTTP_PREFIX_LENGTH > s.length) return 0;
	// h | H
	if (ascii_to_lower(s.charCodeAt(pos)) !== H_LOWER) return 0;
	// 'ttps://' (7 chars) or 'ttp://' (6 chars)
	if (
		ascii_to_lower(s.charCodeAt(pos + 1)) === 116 /* t */ &&
		ascii_to_lower(s.charCodeAt(pos + 2)) === 116 /* t */ &&
		ascii_to_lower(s.charCodeAt(pos + 3)) === 112 /* p */
	) {
		if (
			pos + HTTPS_PREFIX_LENGTH <= s.length &&
			ascii_to_lower(s.charCodeAt(pos + 4)) === 115 /* s */ &&
			s.charCodeAt(pos + 5) === COLON &&
			s.charCodeAt(pos + 6) === SLASH &&
			s.charCodeAt(pos + 7) === SLASH
		) {
			return HTTPS_PREFIX_LENGTH;
		}
		if (
			s.charCodeAt(pos + 4) === COLON &&
			s.charCodeAt(pos + 5) === SLASH &&
			s.charCodeAt(pos + 6) === SLASH
		) {
			return HTTP_PREFIX_LENGTH;
		}
	}
	return 0;
};

/**
 * Whether a char code is an ASCII letter.
 *
 * @nodocs
 */
export const is_letter = (char_code: number): boolean =>
	(char_code >= A_UPPER && char_code <= Z_UPPER) || (char_code >= A_LOWER && char_code <= Z_LOWER);

/**
 * Whether a char code can appear in a tag or attribute name: an ASCII letter or digit, `-`, or
 * `_`. The first char must also pass `is_letter`.
 *
 * @nodocs
 */
export const is_tag_name_char = (char_code: number): boolean =>
	is_letter(char_code) ||
	(char_code >= ZERO && char_code <= NINE) ||
	char_code === HYPHEN ||
	char_code === UNDERSCORE;

/**
 * Whether a char code is an ASCII letter or digit, the word chars of mdz's boundary rules.
 * Everything else is a boundary, including `_`, CJK, and accented letters.
 *
 * @nodocs
 */
export const is_word_char = (char_code: number): boolean =>
	(char_code >= A_UPPER && char_code <= Z_UPPER) ||
	(char_code >= A_LOWER && char_code <= Z_LOWER) ||
	(char_code >= ZERO && char_code <= NINE);

/**
 * Whether a char on the outer side of an emphasis delimiter blocks it: the char before an
 * opener, or after a closer. A word char does. So does `_` for the `_` delimiter, which keeps
 * runs like `__init__` literal.
 *
 * @param delimiter - the delimiter being opened or closed
 * @nodocs
 */
export const is_delimiter_outer_blocker = (char_code: number, delimiter: string): boolean =>
	is_word_char(char_code) || (char_code === UNDERSCORE && delimiter === '_');

/**
 * Whether a char on the inner side of an emphasis delimiter blocks it: the char after an
 * opener, or before a closer. Whitespace does, so `** x **` and `2 ** 3 ** 4` stay literal, and
 * a stray delimiter can't pair a closer with the next opener and format the text between two
 * spans.
 *
 * @nodocs
 */
export const is_delimiter_inner_blocker = (char_code: number): boolean =>
	char_code === NEWLINE || is_line_whitespace(char_code);

/**
 * The chars allowed in a link reference: those of RFC 3986 except `[` and `]`. The set includes
 * delimiters like `*` and `_`, so an auto-link's scan runs over them.
 */
const PATH_CHAR_TABLE: Uint8Array = (() => {
	const t = new Uint8Array(128);
	for (let i = A_UPPER; i <= Z_UPPER; i++) t[i] = 1;
	for (let i = A_LOWER; i <= Z_LOWER; i++) t[i] = 1;
	for (let i = ZERO; i <= NINE; i++) t[i] = 1;
	// unreserved: - . _ ~
	t[HYPHEN] = 1;
	t[PERIOD] = 1;
	t[UNDERSCORE] = 1;
	t[TILDE] = 1;
	// sub-delims: ! $ & ' ( ) * + , ; =
	t[EXCLAMATION] = 1;
	t[DOLLAR] = 1;
	t[AMPERSAND] = 1;
	t[APOSTROPHE] = 1;
	t[LEFT_PAREN] = 1;
	t[RIGHT_PAREN] = 1;
	t[ASTERISK] = 1;
	t[PLUS] = 1;
	t[COMMA] = 1;
	t[SEMICOLON] = 1;
	t[EQUALS] = 1;
	// path allowed: : @
	t[COLON] = 1;
	t[AT] = 1;
	// separators: / ? #
	t[SLASH] = 1;
	t[QUESTION] = 1;
	t[HASH] = 1;
	// percent-encoding: %
	t[PERCENT] = 1;
	return t;
})();

/**
 * Whether a char code can appear in a link reference, for markdown links and auto-links alike.
 *
 * @nodocs
 */
export const is_valid_path_char = (char_code: number): boolean =>
	char_code < 128 && PATH_CHAR_TABLE[char_code] === 1;

// Character classes for the parsers' plain-text run scanners. A char with a zero class can't
// end or interrupt a text run.

/**
 * Always ends a text run: a backtick, or one of `*` `_` `~` `[` `]` `<`.
 *
 * @nodocs
 */
export const TEXT_CLASS_STOP = 1;
/**
 * `\n`, which ends a text run or not depending on what follows.
 *
 * @nodocs
 */
export const TEXT_CLASS_NEWLINE = 2;
/**
 * `h` or `H`, which can start a URL scheme.
 *
 * @nodocs
 */
export const TEXT_CLASS_URL = 4;
/**
 * `.`, which can start a relative path.
 *
 * @nodocs
 */
export const TEXT_CLASS_PATH = 8;
/**
 * `\`, which can escape a pipe, in table cells only.
 *
 * @nodocs
 */
export const TEXT_CLASS_BACKSLASH = 16;

/** @nodocs */
export const TEXT_SCAN_CLASS: Uint8Array = (() => {
	const t = new Uint8Array(128);
	t[BACKTICK] = TEXT_CLASS_STOP;
	t[ASTERISK] = TEXT_CLASS_STOP;
	t[UNDERSCORE] = TEXT_CLASS_STOP;
	t[TILDE] = TEXT_CLASS_STOP;
	t[LEFT_BRACKET] = TEXT_CLASS_STOP;
	t[RIGHT_BRACKET] = TEXT_CLASS_STOP;
	t[LEFT_ANGLE] = TEXT_CLASS_STOP;
	t[NEWLINE] = TEXT_CLASS_NEWLINE;
	t[H_LOWER] = TEXT_CLASS_URL;
	t[H_UPPER] = TEXT_CLASS_URL;
	t[PERIOD] = TEXT_CLASS_PATH;
	t[BACKSLASH] = TEXT_CLASS_BACKSLASH;
	return t;
})();

/** Whether a char code is punctuation that never ends a URL or path reference. */
const is_trailing_punctuation = (char_code: number): boolean =>
	char_code === PERIOD ||
	char_code === COMMA ||
	char_code === SEMICOLON ||
	char_code === COLON ||
	char_code === EXCLAMATION ||
	char_code === QUESTION ||
	char_code === RIGHT_BRACKET;

/**
 * Trims the end of a scanned URL or path that reads as the surrounding prose, until neither of
 * these is left:
 *
 * - the punctuation `.,;:!?]`
 * - a `)` with no matching `(`, so a balanced `(…)` stays
 *
 * What's left can be only the prefix, like `https://`, or empty. The parsers never pass a `]`,
 * which `is_valid_path_char` rejects: it's trimmed for direct callers.
 */
export const mdz_trim_url_punctuation = (url: string): string => {
	let end = url.length;
	// paren counts over the untrimmed prefix — counted once, on the first
	// trailing `)`; the chars trimmed after that hold no parens except the
	// trimmed `)` themselves, which decrement `close_count`
	let open_count = -1;
	let close_count = 0;

	for (;;) {
		while (end > 0 && is_trailing_punctuation(url.charCodeAt(end - 1))) end--;
		if (end === 0 || url.charCodeAt(end - 1) !== RIGHT_PAREN) break;
		if (open_count === -1) {
			open_count = 0;
			for (let i = 0; i < end; i++) {
				const char = url.charCodeAt(i);
				if (char === LEFT_PAREN) open_count++;
				else if (char === RIGHT_PAREN) close_count++;
			}
		}
		if (close_count <= open_count) break; // balanced — the `)` belongs to the reference
		end--;
		close_count--;
	}

	return end === url.length ? url : url.slice(0, end);
};

/**
 * The end of the run of reference chars at `start`, before any trailing trim
 * (`mdz_trim_url_punctuation`).
 *
 * @param paren_opened - whether a `(` comes right before the path (see `is_path_boundary`). The
 *   path then also ends before the `)` that matches it, so `(./Foo_(bar))` scans `./Foo_(bar)`
 *
 * @nodocs
 */
export const scan_uri_chars_end = (text: string, start: number, paren_opened: boolean): number => {
	let i = start;
	let depth = 0;
	while (i < text.length) {
		const c = text.charCodeAt(i);
		if (!is_valid_path_char(c)) break;
		if (paren_opened) {
			if (c === LEFT_PAREN) depth++;
			else if (c === RIGHT_PAREN) {
				if (depth === 0) break;
				depth--;
			}
		}
		i++;
	}
	return i;
};

/**
 * Whether a path reference is only its prefix, `./` or `../`, which is never auto-linked.
 *
 * @nodocs
 */
export const is_bare_path_prefix = (reference: string): boolean =>
	reference === './' || reference === '../';

/** The char code `distance` chars before `index`, or `-1` past the start of the text. */
const char_code_before = (text: string, index: number, distance: number): number =>
	index >= distance ? text.charCodeAt(index - distance) : -1;

/**
 * Whether an auto-linked path (`./…`, `../…`) may start after the given chars: at the start of
 * the input, after a space, tab, or newline, or after a `(`.
 *
 * The `(` counts only when no word char or `]` comes before it. So `(./foo.md)` and
 * `(see ./docs)` link, and the call-shaped `foo(./bar)` and a failed link's `[text](./foo bar)`
 * stay literal.
 *
 * @param prev - the char code directly before the path, or `-1` at the start of the input
 * @param before_prev - the char code before `prev`, or `-1` when there is none
 * @nodocs
 */
export const is_path_boundary = (prev: number, before_prev: number): boolean =>
	prev === -1 ||
	prev === SPACE ||
	prev === NEWLINE ||
	prev === TAB ||
	(prev === LEFT_PAREN && before_prev !== RIGHT_BRACKET && !is_word_char(before_prev));

/**
 * Whether an auto-linked path starts at `index`: a `./` or `../` at a path boundary
 * (`is_path_boundary`), with a next char that isn't a space, tab, newline, or slash.
 *
 * @nodocs
 */
export const is_at_relative_path = (text: string, index: number): boolean => {
	if (text.charCodeAt(index) !== PERIOD) return false;
	if (!is_path_boundary(char_code_before(text, index, 1), char_code_before(text, index, 2))) {
		return false;
	}
	const remaining = text.length - index;
	// Check for ../ (at least 4 chars: ../x)
	if (
		remaining >= 4 &&
		text.charCodeAt(index + 1) === PERIOD &&
		text.charCodeAt(index + 2) === SLASH
	) {
		const after = text.charCodeAt(index + 3);
		return after !== SPACE && after !== NEWLINE && after !== TAB && after !== SLASH;
	}
	// Check for ./ (at least 3 chars: ./x)
	if (remaining >= 3 && text.charCodeAt(index + 1) === SLASH) {
		const after = text.charCodeAt(index + 2);
		return after !== SPACE && after !== NEWLINE && after !== TAB && after !== SLASH;
	}
	return false;
};

/** Extracts plain text content from an array of mdz nodes, recursing into children. */
export const mdz_text_content = (nodes: Array<MdzNode>): string =>
	nodes
		.map((n) => ('children' in n ? mdz_text_content(n.children) : 'content' in n ? n.content : ''))
		.join('');

/**
 * Lowercases, drops everything but ASCII letters, digits, `_`, `-`, and whitespace, then turns
 * each run of whitespace and `-` into one `-`, with none at the ends.
 */
const slugify = (str: string): string =>
	str
		.toLowerCase()
		.replace(/[^\s\w-]/g, '')
		.split(/[\s-]+/g)
		.filter(Boolean)
		.join('-');

/**
 * Generates a heading's `id` from its child nodes: its text as a lowercase slug,
 * `async-patterns` for `## Async Patterns`.
 *
 * Of the letters and digits only ASCII ones survive: `Café` gives `caf`, and `你好` gives an empty
 * string. Ids aren't deduplicated: two headings with the same text get the same one.
 */
export const mdz_heading_id = (nodes: Array<MdzNode>): string => slugify(mdz_text_content(nodes));

/** `mdz_heading_id` for a heading's plain text, for a caller with no nodes. */
export const mdz_heading_id_from_text = (text: string): string => slugify(text);

/**
 * Prepares top-level nodes for inline rendering: a lone paragraph is replaced by its children,
 * so that the output has no `<p>`. Anything else returns unchanged, block elements included.
 */
export const mdz_unwrap_inline = (nodes: Array<MdzNode>): Array<MdzNode> => {
	const first = nodes[0];
	return nodes.length === 1 && first?.type === 'Paragraph' ? first.children : nodes;
};

const URL_PATTERN = /^https?:\/\/[^\s)\]}<>.,:/?#!]/i;
/**
 * Whether a string starts with `https://` or `http://`, in any case, then a char other than
 * whitespace and `)]}<>.,:/?#!`. The rest isn't checked: `https://a b` passes.
 */
export const mdz_is_url = (s: string): boolean => URL_PATTERN.test(s);

const SAFE_PROTOCOL_PATTERN = /^https?:\/\//i;
/**
 * Whether a link reference is safe as an `href`: it has no colon, or it starts with `https://`
 * or `http://`. That rejects `javascript:` and `data:`, and also a path that holds a colon,
 * like `./file.ts:12`. A protocol-relative `//host` passes.
 */
export const mdz_is_safe_reference = (reference: string): boolean =>
	!reference.includes(':') || SAFE_PROTOCOL_PATTERN.test(reference);

const VOID_ELEMENTS = new Set([
	'area',
	'base',
	'br',
	'col',
	'embed',
	'hr',
	'img',
	'input',
	'link',
	'meta',
	'source',
	'track',
	'wbr'
]);

/**
 * Whether an element name is an HTML void element, like `br` or `img`. The renderers drop a
 * void element's children.
 */
// TODO the parsers don't know void-ness — `<br>text</br>` parses as an open/close
// pair with children that renderers silently drop; consider treating void tags as
// implicitly self-closing at parse time, or rejecting the open/close form
export const mdz_is_void_element = (name: string): boolean => VOID_ELEMENTS.has(name);

/**
 * The attributes that mdz content can set on an HTML element. The renderers drop the rest.
 *
 * On any element, none of them takes a URL or a script, moves focus, or can clobber the DOM as
 * `id` and `name` do. That's what lets one list serve whichever elements a consumer registers,
 * so hold an addition to the same test.
 */
export const ALLOWED_ELEMENT_ATTRIBUTES: ReadonlySet<string> = new Set([
	'class',
	'title',
	'lang',
	'dir',
	'role',
	'aria-label',
	'aria-hidden',
	'aria-describedby',
	'aria-labelledby'
]);

/**
 * Filters a tag's parsed attributes to those in `allowlist`, as an object to spread onto the
 * element. Each dropped name logs a warning in dev.
 */
export const mdz_filter_element_attributes = (
	element_name: string,
	attributes: Array<MdzAttribute>,
	allowlist: ReadonlySet<string>
): Record<string, string | true> => {
	const filtered: Record<string, string | true> = {};
	for (const attr of attributes) {
		if (allowlist.has(attr.name)) {
			filtered[attr.name] = attr.value;
		} else if (DEV) {
			console.warn(
				`mdz: dropped disallowed attribute \`${attr.name}\` on <${element_name}> — not in the element attribute allowlist`
			);
		}
	}
	return filtered;
};

/**
 * Filters a tag's parsed attributes to the component's registered `props`, as an object to
 * spread onto the component. Each dropped name logs a warning in dev.
 *
 * @param props - `undefined` allows no attributes, `'all'` allows every one
 */
export const mdz_filter_component_attributes = (
	component_name: string,
	attributes: Array<MdzAttribute>,
	props: MdzComponentProps | undefined
): Record<string, string | true> => {
	const filtered: Record<string, string | true> = {};
	for (const attr of attributes) {
		if (props === 'all' || props?.includes(attr.name)) {
			filtered[attr.name] = attr.value;
		} else if (DEV) {
			console.warn(
				`mdz: dropped attribute \`${attr.name}\` on <${component_name}> — not in its registered props`
			);
		}
	}
	return filtered;
};

/** Normalizes a component registry entry to its config form. */
export const mdz_component_config = (
	entry: Component<any, any> | MdzComponentConfig
): MdzComponentConfig => (typeof entry === 'function' ? { component: entry } : entry);

/**
 * Formats attributes in mdz syntax (` name="value"` or ` name`), for an unregistered
 * tag's placeholder. The result isn't escaped, so render it as text.
 *
 * A value holding a `"` is quoted with `'`. A parsed value never holds both.
 */
export const mdz_format_unregistered_attributes = (attributes: Array<MdzAttribute>): string => {
	let text = '';
	for (const attr of attributes) {
		if (attr.value === true) {
			text += ` ${attr.name}`;
		} else {
			const quote = attr.value.includes('"') ? "'" : '"';
			text += ` ${attr.name}=${quote}${attr.value}${quote}`;
		}
	}
	return text;
};

/**
 * Resolves a relative path against a base path, folding `.` and `..` segments. Excess `..`
 * segments stop at the root. A query or fragment in the reference is kept as written.
 *
 * @param reference - a path starting with `./` or `../`
 * @param base - an absolute path, like `/docs/usage/`. It's treated as a directory with or
 *   without the trailing slash, and an empty string is the root
 * @returns the absolute path, like `/docs/usage/grammar`, or `/` for the root
 */
export const mdz_resolve_relative_path = (reference: string, base: string): string => {
	const segments = base.split('/');
	// Remove trailing empty from split (e.g., '/docs/usage/' → ['', 'docs', 'usage', ''])
	// but keep the root segment ([''] from '' base or ['', ''] from '/').
	if (segments.length > 1 && segments.at(-1) === '') segments.pop();
	const suffix_index = reference.search(/[?#]/);
	const path = suffix_index === -1 ? reference : reference.slice(0, suffix_index);
	const suffix = suffix_index === -1 ? '' : reference.slice(suffix_index);
	for (const segment of path.split('/')) {
		if (segment === '.' || segment === '') continue;
		if (segment === '..') {
			if (segments.length > 1) segments.pop(); // clamp at root
		} else {
			segments.push(segment);
		}
	}
	if (path.endsWith('/')) segments.push('');
	return (segments.join('/') || '/') + suffix;
};

/**
 * Strips a path's leading slashes, for the pathname form that SvelteKit's `resolve()` takes.
 * Backslashes, tabs, and line breaks go too, since browsers read `/\host` and `/<tab>/host` as
 * protocol-relative.
 */
const strip_leading_slashes = (path: string): string => {
	let i = 0;
	for (;;) {
		const c = path.charCodeAt(i);
		if (c !== SLASH && c !== BACKSLASH && c !== TAB && c !== NEWLINE && c !== CARRIAGE_RETURN)
			break;
		i++;
	}
	return path.slice(i);
};

/**
 * How a `Link` node's `reference` renders, as classified by `mdz_classify_link`.
 *
 * @nodocs
 */
export type MdzLinkRender =
	/** Unsafe protocol — render children only, no `<a>`. */
	| { kind: 'unsafe' }
	/**
	 * Absolute path, or a relative one resolved against the base: render `resolve(path)`, from
	 * `$app/paths`. `path` has no leading slash, the pathname form that `resolve()` prefixes
	 * and otherwise keeps verbatim.
	 */
	| { kind: 'resolve'; path: string }
	/** Internal fragment/query/relative/bare ref — raw `href`, no `resolve()`. */
	| { kind: 'internal'; href: string }
	/** External link — raw `href` plus `target="_blank" rel="noopener"`. */
	| { kind: 'external'; href: string };

/**
 * Classifies how a `Link` reference renders. Every renderer uses it, so that the safety gate
 * and the choice of `resolve()` or a raw `href` can't drift between them.
 *
 * An absolute reference is an authored URL, not a SvelteKit route id. As a route id,
 * `resolve()` would drop its `(group)` and empty segments, decode `[x+nn]` escapes, and throw
 * on `[param]` segments. So it's passed without its leading slashes, which also keeps `//host`
 * under the site's base rather than protocol-relative.
 *
 * A streamed link that's still open has no reference to classify, and `MdzStreamNodeView` renders
 * only its children.
 *
 * @param link_type - `undefined` classifies as external
 * @param base - the path that relative references resolve against, or `undefined` to leave them
 *   to the browser
 * @nodocs
 */
export const mdz_classify_link = (
	reference: string,
	link_type: 'internal' | 'external' | undefined,
	base: string | undefined
): MdzLinkRender => {
	if (!mdz_is_safe_reference(reference)) return { kind: 'unsafe' };
	if (link_type === 'internal') {
		if (reference.startsWith('.') && base) {
			return {
				kind: 'resolve',
				path: strip_leading_slashes(mdz_resolve_relative_path(reference, base))
			};
		}
		// fragment/query/relative/bare — not under the base, so a raw `href`
		if (!reference.startsWith('/')) return { kind: 'internal', href: reference };
		return { kind: 'resolve', path: strip_leading_slashes(reference) };
	}
	return { kind: 'external', href: reference };
};

/**
 * Appends a node to a children array, merging it into the last one when both are `Text`.
 *
 * @mutates dest - pushes `node`, or extends the last node's `content` and `end` in place
 */
export const mdz_push_merging_text = (dest: Array<MdzNode>, node: MdzNode): void => {
	if (node.type === 'Text') {
		const last = dest[dest.length - 1];
		if (last?.type === 'Text') {
			last.content += node.content;
			last.end = node.end;
			return;
		}
	}
	dest.push(node);
};

/**
 * Merges adjacent `Text` nodes. Returns the same array when there are none to merge, and a new
 * one otherwise, leaving the input nodes unchanged.
 */
export const mdz_merge_adjacent_text = (nodes: Array<MdzNode>): Array<MdzNode> => {
	if (nodes.length <= 1) return nodes;

	let needs_merge = false;
	for (let i = 1; i < nodes.length; i++) {
		if (nodes[i - 1]!.type === 'Text' && nodes[i]!.type === 'Text') {
			needs_merge = true;
			break;
		}
	}
	if (!needs_merge) return nodes;

	const merged: Array<MdzNode> = [];
	let pending: MdzNodeText | null = null;

	for (const node of nodes) {
		if (node.type === 'Text') {
			if (pending) {
				pending = {
					type: 'Text',
					content: pending.content + node.content,
					start: pending.start,
					end: node.end
				};
			} else {
				pending = { ...node };
			}
		} else {
			if (pending) {
				merged.push(pending);
				pending = null;
			}
			merged.push(node);
		}
	}

	if (pending) merged.push(pending);

	return merged;
};

/**
 * The one `Component` or `Element` in a paragraph's nodes, or `null` when the paragraph holds
 * anything else but whitespace text. Such a tag isn't wrapped in a paragraph, following MDX.
 *
 * Whitespace here includes Unicode's, unlike in `has_non_whitespace`, so a no-break space
 * beside the tag is dropped.
 */
export const mdz_extract_single_tag = (
	nodes: Array<MdzNode>
): MdzNodeComponent | MdzNodeElement | null => {
	let tag: MdzNodeComponent | MdzNodeElement | null = null;

	for (const node of nodes) {
		if (node.type === 'Component' || node.type === 'Element') {
			if (tag) return null; // Multiple tags
			tag = node;
		} else if (node.type === 'Text') {
			// Allow only whitespace-only text nodes
			if (node.content.trim() !== '') return null;
		} else {
			// Any other node type means not a single tag
			return null;
		}
	}

	return tag;
};
