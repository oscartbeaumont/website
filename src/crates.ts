import { env } from "cloudflare:workers";

/** Totals for every crate owned by oscartbeaumont on crates.io. */
export type CrateDownloads = {
	total: number;
	/** Downloads in the last 90 days, as crates.io reports them. */
	recent: number;
	crates: number;
};

type CachedCrateDownloads = { fetchedAt: number; stats: CrateDownloads };

const KV_KEY = "crates:downloads:v2";
/** How long a cached answer is trusted before crates.io is asked again. */
const FRESH_FOR = 6 * 60 * 60 * 1000;
/** crates.io user id for `oscartbeaumont`. */
const USER_ID = 16796;
const PER_PAGE = 100;

/** One refresh at a time per isolate, so a burst of requests is one lookup. */
let inFlight: Promise<CrateDownloads | null> | undefined;

export function getCrateDownloads(): Promise<CrateDownloads | null> {
	inFlight ??= readOrRefresh().finally(() => {
		inFlight = undefined;
	});
	return inFlight;
}

async function readOrRefresh(): Promise<CrateDownloads | null> {
	const cached = await readCache();
	if (cached && Date.now() - cached.fetchedAt < FRESH_FOR) return cached.stats;

	const stats = await fetchCrateDownloads();
	if (!stats) return cached?.stats ?? null;

	try {
		await env.KV.put(KV_KEY, JSON.stringify({ fetchedAt: Date.now(), stats }), {
			// Kept longer than it is fresh so a failed refresh can still fall back
			// to the last good answer.
			expirationTtl: 60 * 60 * 24 * 30,
		});
	} catch {
		// KV is best-effort; a miss just means one more lookup next time.
	}

	return stats;
}

async function readCache(): Promise<CachedCrateDownloads | null> {
	try {
		const raw = await env.KV.get(KV_KEY);
		if (!raw) return null;
		const parsed = JSON.parse(raw) as CachedCrateDownloads;
		if (
			typeof parsed?.fetchedAt !== "number" ||
			typeof parsed?.stats?.total !== "number" ||
			typeof parsed?.stats?.recent !== "number" ||
			typeof parsed?.stats?.crates !== "number"
		)
			return null;
		return parsed;
	} catch {
		return null;
	}
}

async function fetchCrateDownloads(): Promise<CrateDownloads | null> {
	let total = 0;
	let recent = 0;
	let crates = 0;
	let expected: number | undefined;

	for (let page = 1; page <= 50; page++) {
		let response: Response;
		try {
			response = await fetch(
				`https://crates.io/api/v1/crates?user_id=${USER_ID}&per_page=${PER_PAGE}&page=${page}`,
				{
					headers: {
						Accept: "application/json",
						"User-Agent": "otbeaumont.me (oscartbeaumont@otbeaumont.me)",
					},
					// A cold lookup runs during SSR, so do not let crates.io hold the
					// page open.
					signal: AbortSignal.timeout(5000),
				},
			);
		} catch {
			return null;
		}
		if (!response.ok) return null;

		let body: { crates?: unknown; meta?: { total?: unknown } };
		try {
			body = (await response.json()) as typeof body;
		} catch {
			return null;
		}
		if (!Array.isArray(body.crates)) return null;

		for (const crate of body.crates) {
			const { downloads, recent_downloads } = (crate ?? {}) as {
				downloads?: unknown;
				recent_downloads?: unknown;
			};
			if (typeof downloads !== "number") continue;
			total += downloads;
			if (typeof recent_downloads === "number") recent += recent_downloads;
			crates++;
		}
		if (typeof body.meta?.total === "number") expected = body.meta.total;

		// Stop once every owned crate has been counted, or if the API returns an
		// empty page unexpectedly.
		if (body.crates.length === 0) break;
		if (expected !== undefined && crates >= expected) break;
	}

	return crates > 0 ? { total, recent, crates } : null;
}
