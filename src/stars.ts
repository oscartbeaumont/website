import { env } from "cloudflare:workers";
import { starRepos } from "./resume-data";

/** Star counts keyed by `owner/name`. */
export type StarCounts = Record<string, number>;

type CachedStars = { fetchedAt: number; counts: StarCounts };

const KV_KEY = "github:stars:v1";
/** How long a complete cached answer is trusted before GitHub is asked again. */
const FRESH_FOR = 6 * 60 * 60 * 1000;
/** How long a partial answer waits before retrying the repositories it lacks. */
const PARTIAL_FRESH_FOR = 5 * 60 * 1000;
/** Stay under Cloudflare's simultaneous outgoing connection limit. */
const FETCH_CONCURRENCY = 4;

/** One refresh at a time per isolate, so a burst of requests is one lookup. */
let inFlight: Promise<StarCounts> | undefined;

/**
 * GitHub's unauthenticated API allows 60 requests an hour per IP and a cold
 * cache costs one request per repository. Everyone shares one KV entry, so that
 * budget is only spent when the entry goes stale, not on every visitor.
 */
export function getStarCounts(): Promise<StarCounts> {
	inFlight ??= readOrRefresh().finally(() => {
		inFlight = undefined;
	});
	return inFlight;
}

async function readOrRefresh(): Promise<StarCounts> {
	const cached = await readCache();
	const complete = cached ? hasAllStarCounts(cached.counts) : false;
	if (cached) {
		const freshFor = complete ? FRESH_FOR : PARTIAL_FRESH_FOR;
		if (Date.now() - cached.fetchedAt < freshFor) return cached.counts;
	}

	// A partial failure keeps the previous value for the repositories that did
	// not answer, so one flaky request does not wipe the page. Missing
	// repositories are retried without refetching the ones already cached.
	const repos =
		cached && !complete
			? starRepos.filter((repo) => cached.counts[repo] === undefined)
			: starRepos;
	const counts = await fetchStarCounts(cached?.counts ?? {}, repos);

	try {
		await env.KV.put(
			KV_KEY,
			JSON.stringify({ fetchedAt: Date.now(), counts }),
			{
				// Kept longer than it is fresh so a failed refresh can still fall back
				// to the last good answer.
				expirationTtl: 60 * 60 * 24 * 30,
			},
		);
	} catch {
		// KV is best-effort; a miss just means one more lookup next time.
	}

	return counts;
}

async function readCache(): Promise<CachedStars | null> {
	try {
		const raw = await env.KV.get(KV_KEY);
		if (!raw) return null;
		const parsed = JSON.parse(raw) as CachedStars;
		if (
			typeof parsed?.fetchedAt !== "number" ||
			typeof parsed?.counts !== "object" ||
			parsed.counts === null
		)
			return null;
		return parsed;
	} catch {
		return null;
	}
}

function hasAllStarCounts(counts: StarCounts) {
	return starRepos.every((repo) => counts[repo] !== undefined);
}

/**
 * Refreshes the requested repositories, keeping previous counts for any that
 * did not answer. A repository that has been removed from the project list is
 * dropped rather than kept around forever.
 */
async function fetchStarCounts(
	previous: StarCounts,
	repos: readonly string[],
): Promise<StarCounts> {
	const counts: StarCounts = {};
	for (const repo of starRepos)
		if (previous[repo] !== undefined) counts[repo] = previous[repo];

	let next = 0;
	const worker = async () => {
		while (next < repos.length) {
			const repo = repos[next++];
			try {
				const response = await fetch(`https://api.github.com/repos/${repo}`, {
					headers: {
						Accept: "application/vnd.github+json",
						"User-Agent": "otbeaumont-me",
						"X-GitHub-Api-Version": "2022-11-28",
					},
					// A cold lookup runs during SSR, so do not let one slow repo
					// hold the page open.
					signal: AbortSignal.timeout(5000),
				});
				if (!response.ok) continue;

				const body = (await response.json()) as {
					stargazers_count?: unknown;
				};
				if (typeof body.stargazers_count !== "number") continue;

				counts[repo] = body.stargazers_count;
			} catch {
				// Keep the previous value for this repository.
			}
		}
	};

	await Promise.all(
		Array.from({ length: Math.min(FETCH_CONCURRENCY, repos.length) }, worker),
	);

	return counts;
}
