import { type CrateDownloads, getCrateDownloads } from "./crates";
import { type GitHubStarTotal, getGitHubStarTotal } from "./github-stars";

/** Each half is `null` while its source has never answered. */
export type OpenSourceStats = {
	crates: CrateDownloads | null;
	github: GitHubStarTotal | null;
};

export async function getOpenSourceStats(): Promise<OpenSourceStats> {
	const [crates, github] = await Promise.all([
		getCrateDownloads(),
		getGitHubStarTotal(),
	]);
	return { crates, github };
}
