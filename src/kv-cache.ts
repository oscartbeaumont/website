import { env, waitUntil } from "cloudflare:workers";

/** A value and when it was fetched, in epoch milliseconds. */
export type Cached<T> = { value: T; fetchedAt: number };

/** Entries outlive their freshness so a failed refresh can fall back to them. */
const KEEP_FOR_SECONDS = 60 * 60 * 24 * 30;

/** One refresh at a time per isolate and key, so a burst is one lookup. */
const inFlight = new Map<string, Promise<Cached<unknown> | null>>();

/**
 * Reads `key` from KV, refreshing it once it is older than `freshFor`. A
 * refresh that returns `null` keeps the previous value.
 *
 * With `background`, a stale or missing value is returned straight away and
 * the refresh finishes after the response, for sources too slow or too
 * rate-limited to wait on during a page render.
 */
export async function cachedInKv<T>(
	key: string,
	options: {
		freshFor: number;
		refresh: () => Promise<T | null>;
		isValid: (value: unknown) => value is T;
		background?: boolean;
	},
): Promise<Cached<T> | null> {
	const cached = await read(key, options.isValid);
	if (cached && Date.now() - cached.fetchedAt < options.freshFor) return cached;

	let refreshing = inFlight.get(key) as Promise<Cached<T> | null> | undefined;
	if (!refreshing) {
		refreshing = refresh(key, options.refresh, cached).finally(() => {
			inFlight.delete(key);
		});
		inFlight.set(key, refreshing);
	}

	if (options.background) {
		waitUntil(refreshing);
		return cached;
	}
	return refreshing;
}

async function refresh<T>(
	key: string,
	fetchValue: () => Promise<T | null>,
	previous: Cached<T> | null,
): Promise<Cached<T> | null> {
	let value: T | null;
	try {
		value = await fetchValue();
	} catch {
		value = null;
	}
	if (value === null) return previous;

	const next = { value, fetchedAt: Date.now() };
	try {
		await env.KV.put(key, JSON.stringify(next), {
			expirationTtl: KEEP_FOR_SECONDS,
		});
	} catch {
		// KV is best-effort; a miss just means one more lookup next time.
	}
	return next;
}

async function read<T>(
	key: string,
	isValid: (value: unknown) => value is T,
): Promise<Cached<T> | null> {
	try {
		const raw = await env.KV.get(key);
		if (!raw) return null;
		const parsed = JSON.parse(raw) as Partial<Cached<unknown>>;
		if (typeof parsed?.fetchedAt !== "number" || !isValid(parsed.value))
			return null;
		return { value: parsed.value, fetchedAt: parsed.fetchedAt };
	} catch {
		return null;
	}
}

/** crates.io asks automated clients to say who they are and how to reach them. */
export const USER_AGENT = "otbeaumont.me (+https://otbeaumont.me)";

/** True when every named field of `value` is a number. */
export function hasNumbers<K extends string>(
	value: unknown,
	...keys: K[]
): value is Record<K, number> {
	return (
		typeof value === "object" &&
		value !== null &&
		keys.every(
			(key) => typeof (value as Record<string, unknown>)[key] === "number",
		)
	);
}
