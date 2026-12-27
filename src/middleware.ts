import { randomBytes } from "node:crypto";
import _headers from "virtual:_headers";
import type { StartMiddleware } from "@solidjs/vite-plugin";
import { handleAddyApi } from "./addy/api";
import { isAuthenticated } from "./addy/auth";
import { handleAddyCover, handleAddyImage } from "./addy/images";
import { manifestResponse } from "./addy/manifest";
import { NO_INDEX } from "./addy/robots";
import { listLegacyForApi } from "./addy/store";
import { isAddySite } from "./host";
import { getOpenSourceStats } from "./open-source";
import { handlePostHog } from "./routes/ph_4DkU/[...rest]";
import { getStarCounts } from "./stars";

const middleware: StartMiddleware = async (event, next) => {
	const request = event.request;
	const url = new URL(request.url);
	if (url.pathname.startsWith("/ph_4DkU/"))
		return preventCaching(
			await handlePostHog(request, url.pathname.slice("/ph_4DkU/".length)),
		);
	if (url.pathname.startsWith("/addy/api/")) return handleAddyApi(request, url);
	// The album's Home Screen metadata, built per host so an installed app
	// reopens where it was installed from.
	if (
		url.pathname === "/manifest.webmanifest" &&
		(request.method === "GET" || request.method === "HEAD")
	)
		return manifestResponse(isAddySite());
	// The cover is the one album image a logged-out visitor may see, so it is
	// served before any of the private image routes below.
	if (
		(request.method === "GET" || request.method === "HEAD") &&
		url.pathname === "/addy/cover"
	)
		return handleAddyCover(request);
	if (request.method === "GET" && url.pathname === "/addy/imgs.json") {
		if (!(await isAuthenticated(request)))
			return new Response("Sign in first.", {
				status: 401,
				headers: { "X-Robots-Tag": NO_INDEX },
			});
		return Response.json(await listLegacyForApi(), {
			headers: {
				"Cache-Control": "no-store",
				"X-Robots-Tag": NO_INDEX,
			},
		});
	}
	if (
		(request.method === "GET" || request.method === "HEAD") &&
		(url.pathname.startsWith("/addy/imgs/") ||
			url.pathname.startsWith("/addy/photos/"))
	)
		return handleAddyImage(request, url);

	// The page renders counts from the shared KV cache, and the client refreshes
	// them here so the year-long HTML cache cannot freeze them.
	if (request.method === "GET" && url.pathname === "/api/stars") {
		const counts = await getStarCounts();
		return Response.json(counts, {
			headers: {
				"Cache-Control": "public, max-age=300",
				"Cloudflare-CDN-Cache-Control": "public, max-age=300",
				"X-Robots-Tag": NO_INDEX,
			},
		});
	}

	// Same contract as `/api/stars`: refresh the baked-in open source totals
	// after hydration without waiting for the year-long HTML cache to expire.
	if (request.method === "GET" && url.pathname === "/api/open-source") {
		const stats = await getOpenSourceStats();
		const complete = stats.crates !== null && stats.github !== null;
		return Response.json(stats, {
			headers: complete
				? {
						"Cache-Control": "public, max-age=300",
						"Cloudflare-CDN-Cache-Control": "public, max-age=300",
						"X-Robots-Tag": NO_INDEX,
					}
				: { "Cache-Control": "no-store", "X-Robots-Tag": NO_INDEX },
		});
	}

	const nonce = randomBytes(16).toString("base64");
	event.locals.nonce = nonce;
	// The album renders its signed-in or signed-out page on the server, so a
	// visitor with a session cookie never sees the lock screen flash past. The
	// standalone Addy site serves it from `/` as well as `/addy`.
	const albumPath =
		url.pathname === "/addy" || (url.pathname === "/" && isAddySite());
	// Anything under `/addy` is private, including the paths that turn out not to
	// exist: a 404 is not indexed either, but there is no reason for it to say
	// something different from the rest.
	const privateAlbum = albumPath || url.pathname.startsWith("/addy/");
	if (albumPath)
		event.locals.addyAuthenticated = await isAuthenticated(request);
	// The homepage paints the counts into the cached HTML, then refreshes them
	// from `/api/stars` and `/api/open-source` once hydrated. The album does not
	// show projects.
	if (url.pathname === "/" && !isAddySite())
		[event.locals.starCounts, event.locals.openSource] = await Promise.all([
			getStarCounts(),
			getOpenSourceStats(),
		]);
	// The resume's summary quotes the same crates.io total.
	if (url.pathname === "/resume")
		event.locals.openSource = await getOpenSourceStats();
	const response = await next();
	// Nothing about the album belongs in a search result, and the header is the
	// half of that a crawler sees before it has parsed anything.
	if (privateAlbum) response.headers.set("X-Robots-Tag", NO_INDEX);
	const addyPage = ["/addy", "/"].includes(url.pathname);
	response.headers.set(
		"Content-Security-Policy",
		[
			`default-src 'none'`,
			import.meta.env.DEV
				? `script-src 'self' 'unsafe-inline'`
				: `script-src 'strict-dynamic' 'nonce-${nonce}'`,
			addyPage
				? `img-src 'self' blob: data: https://tiles.openfreemap.org`
				: // Client-side navigation keeps the first page's policy, so every page
					// has to allow the images Vite inlines into the others.
					`img-src 'self' data:`,
			`style-src 'self' 'unsafe-inline'`,
			`font-src 'self'`,
			addyPage
				? `connect-src 'self' https://tiles.openfreemap.org; worker-src 'self' blob:; child-src blob:`
				: `connect-src 'self'`,
			// `manifest-src` falls back to `default-src`, which is `'none'`, so the
			// album's Home Screen metadata has to be allowed by name.
			addyPage ? `manifest-src 'self'` : "",
		]
			.filter(Boolean)
			.join(";"),
	);
	// `/` is host-specific: the Addy domain serves the Addy page while
	// `otbeaumont.me` serves the homepage. Workers Caching keys by path, not
	// host, so `Vary: Host` partitions the cache per domain.
	//
	// The album is deliberately left out. Its HTML depends on the session
	// cookie, and the Workers cache is consulted before this code runs with a
	// key that does not include `Cookie`, so a stored copy would be handed to
	// the next visitor — signed in or not. It also counts the days since 20
	// June 2025, which a year-long stored copy would freeze.
	const cacheablePage =
		request.method === "GET" &&
		response.status === 200 &&
		!albumPath &&
		["/", "/brand", "/addy", "/invoicer", "/resume"].includes(url.pathname);
	response.headers.set(
		"Cache-Control",
		cacheablePage ? "no-cache, no-transform" : "no-store, no-transform",
	);
	if (cacheablePage) {
		response.headers.set(
			"Cloudflare-CDN-Cache-Control",
			"public, max-age=31536000",
		);
		response.headers.append("Vary", "Host");
	}
	for (const [header, value] of Object.entries(_headers["/*"]))
		response.headers.set(header, value);
	const pageExists = ["/", "/brand", "/addy", "/invoicer", "/resume"].includes(
		url.pathname,
	);
	if (!pageExists && response.status === 200)
		return new Response(response.body, {
			status: 404,
			statusText: "Not Found",
			headers: response.headers,
		});
	return response;
};

function preventCaching(response: Response) {
	// Some upstream responses (for example `fetch` results from PostHog) have
	// immutable headers, so copy them into a fresh, mutable Response.
	const headers = new Headers(response.headers);
	headers.set("Cache-Control", "no-store");
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	});
}

export default middleware;
