import { listOwnedCrates } from "./crates";
import { type Cached, cachedInKv, hasNumbers, USER_AGENT } from "./kv-cache";

/** Crates published by other people that depend on one of ours. */
export type CrateDependents = { dependents: number };

/**
 * Only the most downloaded crates are asked about. The long tail has no
 * dependents worth the requests, so the count is a floor, not an estimate.
 */
const TOP_CRATES = 10;
const PER_PAGE = 100;
/** Stays inside the 30 seconds a Worker may keep working after responding. */
const MAX_REQUESTS = 20;
/** crates.io asks crawlers to make at most one request a second. */
const REQUEST_INTERVAL = 1000;

/**
 * Pacing the requests makes a refresh take about fifteen seconds, far too long
 * to hold a page for, so it runs after the response and the section shows the
 * last count (or nothing, the very first time) until it lands.
 */
export function getCrateDependents(): Promise<Cached<CrateDependents> | null> {
	return cachedInKv("crates:dependents:v1", {
		freshFor: 24 * 60 * 60 * 1000,
		background: true,
		isValid: (value): value is CrateDependents =>
			hasNumbers(value, "dependents"),
		refresh: countDependents,
	});
}

async function countDependents(): Promise<CrateDependents | null> {
	const owned = await listOwnedCrates();
	if (!owned) return null;

	// A crate of ours depending on another of ours (`specta-typescript` on
	// `specta`, say) is not adoption, so only other people's crates count, and
	// each counts once however many of ours it uses.
	const ours = new Set(owned.map((crate) => crate.name));
	const dependents = new Set<string>();
	let requests = 1;

	for (const crate of owned.slice(0, TOP_CRATES)) {
		for (let page = 1; requests < MAX_REQUESTS; page++) {
			await new Promise((resolve) => setTimeout(resolve, REQUEST_INTERVAL));
			requests++;

			const response = await fetch(
				`https://crates.io/api/v1/crates/${encodeURIComponent(crate.name)}/reverse_dependencies?per_page=${PER_PAGE}&page=${page}`,
				{
					headers: { Accept: "application/json", "User-Agent": USER_AGENT },
					signal: AbortSignal.timeout(5000),
				},
			);
			if (!response.ok) return null;

			const body = (await response.json()) as {
				versions?: { crate?: unknown }[];
				meta?: { total?: unknown };
			};
			if (!Array.isArray(body.versions)) return null;

			for (const version of body.versions)
				if (typeof version?.crate === "string" && !ours.has(version.crate))
					dependents.add(version.crate);

			const total = typeof body.meta?.total === "number" ? body.meta.total : 0;
			if (body.versions.length < PER_PAGE || page * PER_PAGE >= total) break;
		}
	}

	return { dependents: dependents.size };
}
