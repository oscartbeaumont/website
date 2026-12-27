import { getRequestEvent, isServer } from "@solidjs/web";
import { type Accessor, createSignal, onSettled } from "solid-js";
import type { OpenSourceStats } from "./open-source";

const emptyOpenSource: OpenSourceStats = {
	crates: null,
	dependents: null,
	npm: null,
	github: null,
	updatedAt: null,
};

/** Values the server rendered, so hydration does not pop the numbers in. */
function readOpenSourceStats(): OpenSourceStats {
	if (isServer)
		return (
			(getRequestEvent()?.locals.openSource as OpenSourceStats | undefined) ??
			emptyOpenSource
		);

	const element = document.querySelector<HTMLElement>("[data-open-source]");
	if (!element?.dataset.openSource) return emptyOpenSource;
	try {
		return {
			...emptyOpenSource,
			...(JSON.parse(element.dataset.openSource) as Partial<OpenSourceStats>),
		};
	} catch {
		return emptyOpenSource;
	}
}

/**
 * The crates.io and GitHub totals for a page whose middleware put them in
 * `locals.openSource`. Render `<OpenSourceSnapshot value={initial} />` once on
 * the page so hydration starts from the server's values.
 */
export function createOpenSourceStats(): {
	stats: Accessor<OpenSourceStats>;
	initial: OpenSourceStats;
} {
	const initial = readOpenSourceStats();
	const [stats, setStats] = createSignal(initial);

	// The HTML can sit in the CDN cache for a year, so refresh the baked-in
	// totals from the same origin as soon as the page hydrates. A source that
	// fails keeps its server-rendered value rather than disappearing.
	onSettled(() => {
		if (isServer) return;
		let cancelled = false;

		void (async () => {
			try {
				const response = await fetch("/api/open-source", {
					headers: { Accept: "application/json" },
				});
				if (!response.ok) return;
				const next = (await response.json()) as Partial<OpenSourceStats>;
				if (cancelled || !next || typeof next !== "object") return;
				setStats((previous) => ({
					crates: next.crates ?? previous.crates,
					dependents: next.dependents ?? previous.dependents,
					npm: next.npm ?? previous.npm,
					github: next.github ?? previous.github,
					updatedAt: next.updatedAt ?? previous.updatedAt,
				}));
			} catch {
				// Keep the server-rendered values.
			}
		})();

		return () => {
			cancelled = true;
		};
	});

	return { stats, initial };
}

export const OpenSourceSnapshot = (props: { value: OpenSourceStats }) => (
	<div hidden data-open-source={JSON.stringify(props.value)} />
);
