import { getContext, setContext } from 'svelte';

// a function rather than a class, for the overloaded types

// TODO maybe remove `error_message`?

/**
 * Creates a typed Svelte context: `get`, `get_maybe`, and `set` over a private key. When no
 * value is set, `get` throws and `get_maybe` returns `undefined`. `null` counts as a value.
 *
 * With a `fallback`, `get` calls it instead of throwing, `set` called with no argument stores
 * its result, and `get_maybe` is omitted from the type.
 *
 * Vendored from `@fuzdev/fuz_ui/context_helpers.ts`, since fuz_ui sits above mdz in the
 * dependency graph. Consumers should import fuz_ui's.
 *
 * @nodocs
 */
export function create_context<T>(fallback: () => T): {
	get: () => T;
	set: (value?: T) => T;
};
export function create_context<T>(): {
	get: (error_message?: string) => T;
	get_maybe: () => T | undefined;
	set: (value: T) => T;
};
export function create_context<T>(fallback?: () => T): {
	get: (error_message?: string) => T;
	get_maybe: () => T | undefined;
	set: (value?: T) => T;
} {
	const key = Symbol();
	const get_maybe = () => {
		const value: T | undefined = getContext(key);
		// not `??`, which would replace a `null` value with the fallback
		return value === undefined ? fallback?.() : value;
	};
	return {
		get: (error_message?: string) => {
			const value = get_maybe();
			if (value === undefined) throw Error(error_message ?? 'context value is not set');
			return value;
		},
		get_maybe,
		// this is typesafe, so no runtime check:
		set: (value: T | undefined = fallback?.()) => setContext(key, value)!
	};
}
