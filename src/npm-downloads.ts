import { type Cached, cachedInKv, hasNumbers, USER_AGENT } from "./kv-cache";

/** Last year's downloads across the npm packages `oscartbeaumont` maintains. */
export type NpmDownloads = { downloads: number; packages: number };

const MAINTAINER = "oscartbeaumont";
/**
 * Packages published for an employer rather than as open source of my own.
 * Matched by name, or by scope when the entry ends in `/`.
 */
const EXCLUDED = ["@theaiplatform/", "create-tap-miniapp"];
/** Stay under Cloudflare's simultaneous outgoing connection limit. */
const FETCH_CONCURRENCY = 4;

/**
 * npm only serves download counts for the last 18 months, so there is no
 * all-time total to show; the last year is the honest figure.
 */
export function getNpmDownloads(): Promise<Cached<NpmDownloads> | null> {
	return cachedInKv("npm:downloads:v1", {
		freshFor: 6 * 60 * 60 * 1000,
		isValid: (value): value is NpmDownloads =>
			hasNumbers(value, "downloads", "packages"),
		refresh: fetchNpmDownloads,
	});
}

async function fetchNpmDownloads(): Promise<NpmDownloads | null> {
	const packages = await listPackages();
	if (!packages) return null;

	let downloads = 0;
	let failed = false;
	let next = 0;
	const worker = async () => {
		while (next < packages.length && !failed) {
			const name = packages[next++];
			const count = await fetchLastYear(name);
			if (count === null) failed = true;
			else downloads += count;
		}
	};
	await Promise.all(
		Array.from(
			{ length: Math.min(FETCH_CONCURRENCY, packages.length) },
			worker,
		),
	);

	// A missing package would read as downloads dropping, so keep the last
	// complete answer instead.
	return failed ? null : { downloads, packages: packages.length };
}

async function listPackages(): Promise<string[] | null> {
	const response = await fetch(
		`https://registry.npmjs.org/-/v1/search?text=maintainer:${MAINTAINER}&size=250`,
		{
			headers: { Accept: "application/json", "User-Agent": USER_AGENT },
			signal: AbortSignal.timeout(5000),
		},
	);
	if (!response.ok) return null;

	const body = (await response.json()) as {
		objects?: { package?: { name?: unknown } }[];
	};
	if (!Array.isArray(body.objects)) return null;

	const names = body.objects
		.map((object) => object?.package?.name)
		.filter((name): name is string => typeof name === "string")
		.filter(
			(name) =>
				!EXCLUDED.some((excluded) =>
					excluded.endsWith("/")
						? name.startsWith(excluded)
						: name === excluded,
				),
		);
	return names.length > 0 ? names : null;
}

async function fetchLastYear(name: string): Promise<number | null> {
	try {
		const response = await fetch(
			`https://api.npmjs.org/downloads/point/last-year/${name}`,
			{
				headers: { Accept: "application/json", "User-Agent": USER_AGENT },
				signal: AbortSignal.timeout(5000),
			},
		);
		// A package published too recently to have stats answers 404.
		if (response.status === 404) return 0;
		if (!response.ok) return null;
		const body = (await response.json()) as { downloads?: unknown };
		return typeof body.downloads === "number" ? body.downloads : null;
	} catch {
		return null;
	}
}
