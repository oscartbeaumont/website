import { type Cached, cachedInKv, hasNumbers, USER_AGENT } from "./kv-cache";

/** Totals for every crate owned by `oscartbeaumont` on crates.io. */
export type CrateDownloads = {
	total: number;
	/** Downloads in the last 90 days, as crates.io reports them. */
	recent: number;
	crates: number;
};

/** One owned crate, as the dependents count needs it. */
export type OwnedCrate = { name: string; downloads: number };

/** crates.io user id for `oscartbeaumont`. */
const USER_ID = 16796;
const PER_PAGE = 100;

export function getCrateDownloads(): Promise<Cached<CrateDownloads> | null> {
	return cachedInKv("crates:downloads:v3", {
		freshFor: 6 * 60 * 60 * 1000,
		isValid: (value): value is CrateDownloads =>
			hasNumbers(value, "total", "recent", "crates"),
		refresh: async () => {
			const crates = await listOwnedCrates();
			if (!crates) return null;
			return {
				total: crates.reduce((sum, crate) => sum + crate.downloads, 0),
				recent: crates.reduce((sum, crate) => sum + crate.recent, 0),
				crates: crates.length,
			};
		},
	});
}

/**
 * Every crate `oscartbeaumont` owns, most downloaded first, or `null` if
 * crates.io did not answer in full: a partial list would undercount.
 */
export async function listOwnedCrates(): Promise<
	(OwnedCrate & { recent: number })[] | null
> {
	const crates: (OwnedCrate & { recent: number })[] = [];

	for (let page = 1; page <= 20; page++) {
		const response = await fetch(
			`https://crates.io/api/v1/crates?user_id=${USER_ID}&sort=downloads&per_page=${PER_PAGE}&page=${page}`,
			{
				headers: { Accept: "application/json", "User-Agent": USER_AGENT },
				// A cold lookup runs during SSR, so do not let crates.io hold the
				// page open.
				signal: AbortSignal.timeout(5000),
			},
		);
		if (!response.ok) return null;

		const body = (await response.json()) as {
			crates?: {
				name?: unknown;
				downloads?: unknown;
				recent_downloads?: unknown;
			}[];
			meta?: { total?: unknown };
		};
		if (!Array.isArray(body.crates)) return null;

		for (const crate of body.crates) {
			if (
				typeof crate?.name !== "string" ||
				typeof crate.downloads !== "number"
			)
				continue;
			crates.push({
				name: crate.name,
				downloads: crate.downloads,
				recent:
					typeof crate.recent_downloads === "number"
						? crate.recent_downloads
						: 0,
			});
		}

		const expected =
			typeof body.meta?.total === "number" ? body.meta.total : undefined;
		if (body.crates.length < PER_PAGE) break;
		if (expected !== undefined && crates.length >= expected) break;
	}

	return crates.length > 0 ? crates : null;
}
