import { type CrateDependents, getCrateDependents } from "./crate-dependents";
import { type CrateDownloads, getCrateDownloads } from "./crates";
import { type GitHubStarTotal, getGitHubStarTotal } from "./github-stars";
import type { Cached } from "./kv-cache";
import { getNpmDownloads, type NpmDownloads } from "./npm-downloads";

/** Each source is `null` while it has never answered. */
export type OpenSourceStats = {
	crates: CrateDownloads | null;
	dependents: CrateDependents | null;
	npm: NpmDownloads | null;
	github: GitHubStarTotal | null;
	/** When the oldest of the sources above was fetched, in epoch milliseconds. */
	updatedAt: number | null;
};

export async function getOpenSourceStats(): Promise<OpenSourceStats> {
	const [crates, dependents, npm, github] = await Promise.all([
		getCrateDownloads(),
		getCrateDependents(),
		getNpmDownloads(),
		getGitHubStarTotal(),
	]);
	const sources: (Cached<unknown> | null)[] = [crates, dependents, npm, github];
	const fetched = sources
		.filter((source) => source !== null)
		.map((source) => source.fetchedAt);

	return {
		crates: crates?.value ?? null,
		dependents: dependents?.value ?? null,
		npm: npm?.value ?? null,
		github: github?.value ?? null,
		updatedAt: fetched.length > 0 ? Math.min(...fetched) : null,
	};
}

/** True once every source has answered at least once. */
export function isComplete(stats: OpenSourceStats) {
	return (
		stats.crates !== null &&
		stats.dependents !== null &&
		stats.npm !== null &&
		stats.github !== null
	);
}
