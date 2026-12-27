import { type Cached, cachedInKv, hasNumbers } from "./kv-cache";

/** Stars summed across every public, non-fork repository of the owners below. */
export type GitHubStarTotal = {
	stars: number;
	repos: number;
};

/** Accounts whose repositories count towards the total. */
const OWNERS = ["oscartbeaumont", "specta-rs", "mattrax"] as const;
const PER_PAGE = 100;

/**
 * A refresh costs one unauthenticated request per page of repositories (four
 * today), out of GitHub's 60 an hour per IP, and only happens when the shared
 * KV entry goes stale.
 */
export function getGitHubStarTotal(): Promise<Cached<GitHubStarTotal> | null> {
	return cachedInKv("github:star-total:v2", {
		freshFor: 6 * 60 * 60 * 1000,
		isValid: (value): value is GitHubStarTotal =>
			hasNumbers(value, "stars", "repos"),
		refresh: fetchStarTotal,
	});
}

/**
 * Every owner has to answer in full: a total missing one account would read
 * as the stars dropping, so a partial answer keeps the previous one instead.
 */
async function fetchStarTotal(): Promise<GitHubStarTotal | null> {
	const owners = await Promise.all(OWNERS.map(fetchOwnerStars));
	if (owners.some((owner) => owner === null)) return null;
	return (owners as GitHubStarTotal[]).reduce(
		(sum, owner) => ({
			stars: sum.stars + owner.stars,
			repos: sum.repos + owner.repos,
		}),
		{ stars: 0, repos: 0 },
	);
}

async function fetchOwnerStars(owner: string): Promise<GitHubStarTotal | null> {
	let stars = 0;
	let repos = 0;

	for (let page = 1; page <= 10; page++) {
		let body: unknown;
		try {
			const response = await fetch(
				`https://api.github.com/users/${owner}/repos?type=owner&per_page=${PER_PAGE}&page=${page}`,
				{
					headers: {
						Accept: "application/vnd.github+json",
						"User-Agent": "otbeaumont-me",
						"X-GitHub-Api-Version": "2022-11-28",
					},
					// A cold lookup runs during SSR, so do not let GitHub hold the
					// page open.
					signal: AbortSignal.timeout(5000),
				},
			);
			if (!response.ok) return null;
			body = await response.json();
		} catch {
			return null;
		}
		if (!Array.isArray(body)) return null;

		for (const repo of body as {
			fork?: unknown;
			stargazers_count?: unknown;
		}[]) {
			// A fork's stars belong to whoever starred the fork, which is rarely
			// anyone, and counting the upstream would claim someone else's work.
			if (repo?.fork === true) continue;
			if (typeof repo?.stargazers_count !== "number") continue;
			stars += repo.stargazers_count;
			repos++;
		}

		if (body.length < PER_PAGE) break;
	}

	return { stars, repos };
}
