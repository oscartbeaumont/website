import { useNavigate } from "@solidjs/router";
import { getRequestEvent, isServer, type JSX } from "@solidjs/web";
import clsx from "clsx";
import {
	type Accessor,
	createContext,
	createMemo,
	createSignal,
	For,
	onSettled,
	type ParentProps,
	Show,
	useContext,
} from "solid-js";
import IconArrowUpRight from "~icons/heroicons/arrow-up-right20-solid.jsx";
import IconStar from "~icons/heroicons/star-20-solid.jsx";
import IconNpm from "~icons/simple-icons/npm.jsx";

import cratesIoLogoUrl from "../../assets/crates-io-logo.png";
import erynLogoUrl from "../../assets/eryn-logo.png";
import { createDateNow } from "../../date";
import type { OpenSourceStats } from "../../open-source";
import {
	createOpenSourceStats,
	OpenSourceSnapshot,
} from "../../open-source-stats";
import {
	type Experience as ExperienceItem,
	experience,
	formatExperiencePeriod,
	isOpenToWork,
	type Project,
	profile,
	projects,
	skills,
	socials,
	yearsOfExperience,
} from "../../resume-data";
import type { StarCounts } from "../../stars";

/** Values the server rendered, so hydration does not pop the badges in. */
function readStarCounts(): StarCounts {
	if (isServer)
		return (
			(getRequestEvent()?.locals.starCounts as StarCounts | undefined) ?? {}
		);

	const element = document.querySelector<HTMLElement>("[data-star-counts]");
	if (!element?.dataset.starCounts) return {};
	try {
		return JSON.parse(element.dataset.starCounts) as StarCounts;
	} catch {
		return {};
	}
}

const StarCountsContext = createContext<Accessor<StarCounts>>();

export default function Home() {
	const initialStarCounts = readStarCounts();
	const openSource = createOpenSourceStats();
	const [starCounts, setStarCounts] =
		createSignal<StarCounts>(initialStarCounts);

	// The HTML can sit in the CDN cache for a year, so the values baked into it
	// above are refreshed from the same origin as soon as the page hydrates.
	onSettled(() => {
		if (isServer) return;
		let cancelled = false;

		void (async () => {
			try {
				const response = await fetch("/api/stars", {
					headers: { Accept: "application/json" },
				});
				if (!response.ok) return;
				const counts = (await response.json()) as StarCounts;
				if (!cancelled && counts && typeof counts === "object")
					setStarCounts(counts);
			} catch {
				// Keep the server-rendered values.
			}
		})();

		return () => {
			cancelled = true;
		};
	});

	return (
		<StarCountsContext value={starCounts}>
			<Layout>
				<Header />
				<About />
				<WorkingOn />
				<Skills />
				<OpenSource stats={openSource.stats} />
				<Experience />
				<Contact />
			</Layout>
			{/* Hands the server's counts to hydration so the badges do not pop in. */}
			<div hidden data-star-counts={JSON.stringify(initialStarCounts)} />
			<OpenSourceSnapshot value={openSource.initial} />
		</StarCountsContext>
	);
}

export const Layout = (props: ParentProps) => (
	<div class="min-h-screen bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100">
		<div class="max-w-4xl mx-auto px-6 pt-12 pb-3 sm:pb-6">
			{props.children}

			<Footer />
		</div>
	</div>
);

function Header() {
	const navigate = useNavigate();

	return (
		<header class="mb-8">
			<div class="flex flex-col md:flex-row items-center gap-8 mb-8">
				<div class="relative">
					<div class="absolute inset-0 rounded-full bg-gray-200 dark:bg-gray-700 animate-pulse"></div>
					<img
						src={profile.photo}
						alt={profile.name}
						class="relative rounded-full h-36 w-36 border-2 border-gray-50 dark:border-gray-800 shadow-sm"
						onContextMenu={(e) => {
							e.preventDefault();
							navigate("/brand");
						}}
					/>
				</div>
				<div class="flex-1 text-center md:text-left">
					<h1 class="text-5xl md:text-6xl font-bold mb-3 tracking-tight">
						{profile.name}
					</h1>
					<p class="text-xl text-gray-600 dark:text-gray-400 mb-4 leading-relaxed font-medium">
						{profile.role}{" "}
						<span class="text-md font-light">
							from{" "}
							<a
								href={profile.locationHref}
								target="_blank"
								rel="noopener"
								class="hover:text-[#00A5AF]"
							>
								{profile.homeLocation}
							</a>
						</span>
					</p>
					<div class="flex gap-6 items-center justify-center md:justify-start">
						<For each={socials}>
							{(social) => (
								<SocialLink
									title={social.title}
									href={social.href}
									icon={social.icon}
									iconClass={social.iconClass}
									class={social.animation}
								/>
							)}
						</For>
					</div>
				</div>
			</div>
		</header>
	);
}

const SocialLink = (props: {
	href: string;
	title: string;
	icon: (props: { class: string }) => JSX.Element;
	iconClass: string;
	class: string;
}) => (
	<a
		href={props.href}
		target="_blank"
		rel="noopener noreferrer"
		class={clsx(
			"group inline-flex items-center gap-2  text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-100 transition-colors duration-300",
			props.class,
		)}
	>
		{props.icon({ class: props.iconClass })}

		<span class="hidden sm:inline font-medium">{props.title}</span>
	</a>
);

function About() {
	const [now] = createDateNow();
	const years = createMemo(() => yearsOfExperience(now()));

	return (
		<section class="pb-8">
			<div class="prose prose-gray max-w-none text-gray-700 dark:text-gray-300 leading-relaxed text-lg">
				<p>
					I'm a self-taught software engineer working mostly in{" "}
					<a
						class="font-semibold hover:text-[#B7410E]"
						href="https://www.rust-lang.org"
						target="_blank"
						rel="noopener"
					>
						Rust
					</a>{" "}
					and{" "}
					<a
						class="font-semibold hover:text-[#3178C6]"
						href="https://www.typescriptlang.org"
						target="_blank"
						rel="noopener"
					>
						TypeScript
					</a>
					. I've spent {years()} years building desktop and web apps, and I also
					maintain Specta, an open-source Rust library.
				</p>
			</div>
		</section>
	);
}

const tierOneProjects = projects.filter((project) => project.tier === 1);
const tierTwoProjects = projects.filter((project) => project.tier !== 1);

const WorkingOn = () => (
	<section class="pb-6">
		<SectionTitle compact>What I'm working on</SectionTitle>

		<div class="mt-3 sm:ml-6">
			<For each={tierOneProjects}>
				{(project, index) => (
					<div
						class="motion-safe:animate-[riseIn_0.5s_ease-out_backwards]"
						style={{ "animation-delay": `${index() * 70}ms` }}
					>
						<FeaturedProject {...project} />
					</div>
				)}
			</For>
			<div class="mt-3 flex flex-col">
				<For each={tierTwoProjects}>
					{(project, index) => (
						<div
							class="motion-safe:animate-[riseIn_0.5s_ease-out_backwards]"
							style={{
								"animation-delay": `${(index() + tierOneProjects.length) * 70}ms`,
							}}
						>
							<ProjectRow {...project} />
						</div>
					)}
				</For>
			</div>
		</div>

		<div class="mt-4 sm:ml-6 pt-3 border-t border-gray-100 dark:border-gray-800 flex flex-col items-center sm:flex-row sm:flex-wrap sm:items-center gap-y-2 sm:gap-x-4">
			<a
				href="https://tauri.app"
				target="_blank"
				rel="noopener"
				class="group inline-flex items-center gap-1.5 text-sm text-gray-400 dark:text-gray-500 hover:text-gray-700 dark:hover:text-gray-300 transition-colors duration-200"
			>
				<IconLogosTauri class="w-4 h-4 opacity-50 group-hover:opacity-100 transition-opacity duration-200" />
				<span>Tauri Working Group Member</span>
			</a>
			<div class="flex flex-wrap items-center justify-center gap-x-3 gap-y-2 sm:gap-x-2 md:gap-x-3">
				<span class="text-xs font-semibold text-gray-300 dark:text-gray-600 uppercase tracking-wider leading-none">
					Previously
				</span>
				<a
					href="https://github.com/oscartbeaumont/netlify-dynamic-dns"
					target="_blank"
					rel="noopener"
					class="group inline-flex items-center gap-1.5 text-sm text-gray-400 dark:text-gray-500 hover:text-gray-700 dark:hover:text-gray-300 transition-colors duration-200 motion-safe:animate-[spawnIn_0.4s_0s_both]"
				>
					<IconLogosNetlifyIcon class="w-4 h-4 opacity-50 group-hover:opacity-100 transition-opacity duration-200" />
					<span>Netlify Dynamic DNS</span>
				</a>
				<a
					href="https://github.com/oscartbeaumont/vite-plugin-relay"
					target="_blank"
					rel="noopener"
					class="group inline-flex items-center gap-1.5 text-sm text-gray-400 dark:text-gray-500 hover:text-gray-700 dark:hover:text-gray-300 transition-colors duration-200 motion-safe:animate-[spawnIn_0.4s_0.1s_both]"
				>
					<IconLogosRelay class="w-4 h-4 opacity-50 group-hover:opacity-100 transition-opacity duration-200" />
					<span>vite-plugin-relay</span>
				</a>
				<a
					href="https://github.com/oscartbeaumont/ElectronPlayer"
					target="_blank"
					rel="noopener"
					class="group inline-flex items-center gap-1.5 text-sm text-gray-400 dark:text-gray-500 hover:text-gray-700 dark:hover:text-gray-300 transition-colors duration-200 motion-safe:animate-[spawnIn_0.4s_0.2s_both]"
				>
					<IconLogosElectron class="w-4 h-4 opacity-50 group-hover:opacity-100 transition-opacity duration-200" />
					<span>ElectronPlayer</span>
				</a>
				<a
					href="https://eryn.otbeaumont.me"
					target="_blank"
					rel="noopener"
					class="group inline-flex items-center gap-1.5 text-sm text-gray-400 dark:text-gray-500 hover:text-gray-700 dark:hover:text-gray-300 transition-colors duration-200 motion-safe:animate-[spawnIn_0.4s_0.3s_both]"
				>
					<img
						src={erynLogoUrl}
						alt=""
						class="h-4 w-4 object-contain opacity-50 transition-opacity duration-200 group-hover:opacity-100 dark:invert"
					/>
					<span>Eryn</span>
				</a>
			</div>
		</div>
	</section>
);

const projectLinkIconClass = (size: string) =>
	clsx(
		"shrink-0 [&_path]:fill-current [shape-rendering:geometricPrecision]",
		size,
	);

const projectLinkColorClass = (title: string) =>
	clsx(
		"flex items-center text-gray-900 transition-colors duration-300 ease-in-out dark:text-gray-100",
		title === "Discord" && "hover:text-[#5865F2] dark:hover:text-[#5865F2]",
		title === "GitHub" && "hover:text-[#161614] dark:hover:text-white",
	);

/** `1234` reads as `1.2k`, so the badge stays narrow on small screens. */
function formatStars(stars: number) {
	if (stars < 1000) return String(stars);
	const thousands = stars / 1000;
	return `${thousands.toFixed(thousands >= 10 ? 0 : 1)}k`;
}

const StarCount = (props: {
	repo?: string;
	class?: string;
	iconClass?: string;
}) => {
	const counts = useContext(StarCountsContext);
	// A repository without a count yet has no badge, so a cold cache and a
	// zero-star repository both leave the row alone.
	const stars = createMemo(() => {
		const count = props.repo ? counts()[props.repo] : undefined;
		return count !== undefined && count > 0 ? count : undefined;
	});

	return (
		<Show when={stars()}>
			{(count) => (
				<span
					class={clsx(
						// The gap is proportional to the label so the icon stays tight to
						// the digits at every badge size, where a fixed gap reads loose.
						"inline-flex shrink-0 items-center gap-[0.25em] font-medium text-gray-500 tabular-nums dark:text-gray-400",
						props.class,
					)}
					title={`${count().toLocaleString("en-US")} stars on GitHub`}
				>
					<IconHeroiconsStar20Solid
						class={clsx(
							"shrink-0 text-gray-500 transition-colors duration-200 ease-out dark:text-gray-400",
							"group-hover:text-amber-500 group-focus-visible:text-amber-500 dark:group-hover:text-amber-400 dark:group-focus-visible:text-amber-400",
							props.iconClass ?? "h-3 w-3",
						)}
						aria-hidden="true"
					/>
					<span aria-hidden="true" class="leading-none">
						{formatStars(count())}
					</span>
					<span class="sr-only">{count()} stars on GitHub</span>
				</span>
			)}
		</Show>
	);
};

const ProjectRow = (props: Project) => {
	return (
		<div class="flex items-start gap-3 py-1">
			<a
				href={props.href}
				target="_blank"
				rel="noopener"
				class="group flex min-w-0 flex-1 flex-col transition-transform duration-300 ease-in-out motion-safe:hover:translate-x-2"
			>
				<span class="flex h-6 items-center gap-2.5">
					<img
						src={props.logo}
						alt={`${props.name} logo`}
						class={clsx("h-6 w-6 shrink-0 object-contain", props.logoClass)}
					/>
					<span class="flex min-w-0 items-center gap-1">
						<span class="truncate text-[15px] font-semibold text-gray-900 dark:text-gray-100">
							{props.name}
						</span>
						<StarCount repo={props.repo} class="text-[11px]" />
						<IconArrowUpRight
							class="h-3.5 w-3.5 shrink-0 text-gray-400 opacity-0 transition-opacity duration-200 group-hover:opacity-100 dark:text-gray-500"
							aria-hidden="true"
						/>
					</span>
				</span>
				<span class="mt-0.5 text-[12.5px] leading-snug text-gray-600 dark:text-gray-400">
					{props.description}
				</span>
			</a>
			<div class="flex h-6 shrink-0 items-center gap-2.5">
				<For each={props.links ?? []}>
					{(link) => (
						<a
							href={link.href}
							target="_blank"
							rel="noopener"
							title={link.title}
							aria-label={link.title}
							class={projectLinkColorClass(link.title)}
						>
							{link.icon({
								class: projectLinkIconClass("h-[18px] w-[18px]"),
							})}
						</a>
					)}
				</For>
			</div>
		</div>
	);
};

const FeaturedProject = (props: Project) => {
	return (
		<div class="py-1">
			<div class="flex items-center justify-between gap-4">
				<a
					href={props.href}
					target="_blank"
					rel="noopener"
					class="group flex min-w-0 flex-1 items-center gap-3 transition-transform duration-300 ease-in-out motion-safe:hover:translate-x-2"
				>
					<img
						src={props.logo}
						alt={`${props.name} logo`}
						class={clsx("h-10 w-10 shrink-0 object-contain", props.logoClass)}
					/>
					<div class="min-w-0">
						<div class="flex items-center gap-2">
							<div class="text-base font-semibold text-gray-900 dark:text-gray-100">
								{props.name}
							</div>
							<StarCount repo={props.repo} class="text-xs" />
							<IconArrowUpRight
								class="h-4 w-4 shrink-0 text-gray-400 opacity-0 transition-opacity duration-200 group-hover:opacity-100 dark:text-gray-500"
								aria-hidden="true"
							/>
						</div>
						<div class="text-[13.5px] leading-snug text-gray-600 dark:text-gray-400">
							{props.description}
						</div>
					</div>
				</a>
				<div class="flex shrink-0 items-center gap-2">
					<For each={props.links ?? []}>
						{(link) => (
							<a
								href={link.href}
								target="_blank"
								rel="noopener"
								title={link.title}
								aria-label={link.title}
								class={projectLinkColorClass(link.title)}
							>
								{link.icon({
									class: projectLinkIconClass("w-5 h-5"),
								})}
							</a>
						)}
					</For>
				</div>
			</div>
			{props.subsections?.length ? (
				<div class="mt-2 grid grid-cols-[repeat(auto-fit,minmax(140px,1fr))] gap-x-2 gap-y-1 sm:grid-cols-[repeat(auto-fit,minmax(164px,1fr))] sm:gap-x-3 sm:pl-[48px]">
					<For each={props.subsections}>
						{(subsection) => <SubsectionLink {...subsection} />}
					</For>
				</div>
			) : null}
		</div>
	);
};

const SubsectionLink = (props: {
	href: string;
	name: string;
	logo?: (props: { class?: string }) => JSX.Element;
	deprecated?: boolean;
	repo?: string;
}) => (
	<a
		href={props.href}
		target="_blank"
		rel="noopener"
		title={props.deprecated ? `${props.name} (deprecated)` : undefined}
		class={clsx(
			"group flex min-w-0 items-center gap-1 rounded px-0.5 py-0.5 font-mono text-[10px] transition-colors duration-200 sm:text-[11px]",
			props.deprecated
				? "text-gray-300 line-through decoration-dotted hover:bg-gray-100 dark:text-gray-600 dark:hover:bg-gray-800"
				: "text-gray-400 hover:bg-gray-100 hover:text-gray-600 dark:text-gray-500 dark:hover:bg-gray-800 dark:hover:text-gray-300",
		)}
	>
		<span class="flex min-w-0 items-center gap-1">
			<Show
				when={props.logo}
				fallback={<span class="h-3 w-3 shrink-0" aria-hidden="true" />}
			>
				{(logo) => (
					<span
						class={clsx(
							"h-3 w-3 shrink-0 [&>svg]:h-3 [&>svg]:w-3",
							props.deprecated && "opacity-50",
						)}
					>
						{logo()({ class: "h-3 w-3" })}
					</span>
				)}
			</Show>
			<span class="truncate">{props.name}</span>
		</span>
		<StarCount
			repo={props.repo}
			class={clsx("text-[10px]", props.deprecated && "opacity-50")}
			iconClass="h-2.5 w-2.5"
		/>
	</a>
);

const SectionTitle = (
	props: ParentProps<{ compact?: boolean; inline?: boolean }>,
) => (
	<h2
		class={clsx(
			"text-sm font-bold text-neutral-400 dark:text-neutral-500 uppercase tracking-wider",
			props.inline ? undefined : props.compact ? "mb-4" : "mb-8",
		)}
	>
		{props.children}
	</h2>
);

const Skills = () => {
	let containerRef: HTMLDivElement | undefined;
	let wrapperRef: HTMLDivElement | undefined;

	onSettled(() => {
		let animationFrame: number | undefined;
		let clone: HTMLDivElement | undefined;
		let previousTime: number | undefined;

		animationFrame = requestAnimationFrame(() => {
			if (!containerRef || !wrapperRef) return;

			// Clone the skills container for seamless scrolling
			clone = containerRef.cloneNode(true) as HTMLDivElement;
			wrapperRef.appendChild(clone);

			const totalWidth = containerRef.scrollWidth;
			let translateX = 0;
			const pixelsPerSecond = 33;

			const step = (time: number) => {
				if (!wrapperRef) return;
				if (previousTime === undefined) previousTime = time;

				const delta = time - previousTime;
				previousTime = time;

				translateX -= (pixelsPerSecond * delta) / 1000;

				// Reset when we've scrolled one full width
				if (Math.abs(translateX) >= totalWidth) {
					translateX += totalWidth;
				}

				wrapperRef.style.transform = `translateX(${translateX}px)`;
				animationFrame = requestAnimationFrame(step);
			};

			animationFrame = requestAnimationFrame(step);
		});

		return () => {
			if (animationFrame !== undefined) cancelAnimationFrame(animationFrame);
			if (wrapperRef) wrapperRef.style.transform = "";
			clone?.remove();
		};
	});

	return (
		<section class="pb-8">
			<SectionTitle compact>What I use</SectionTitle>

			<div class="relative overflow-hidden mask-[linear-gradient(to_right,transparent,black_20%,black_80%,transparent)] [-webkit-mask-image:linear-gradient(to_right,transparent,black_20%,black_80%,transparent)]">
				<div
					ref={wrapperRef}
					class="flex"
					style={{ "will-change": "transform" }}
				>
					<div ref={containerRef} class="flex gap-6 shrink-0">
						<For each={skills.filter((skill) => skill.featured)}>
							{(skill) => (
								<div class="shrink-0">
									<SkillItem
										name={skill.name}
										href={skill.href}
										logo={skill.logo}
										logoClass={skill.logoClass}
									/>
								</div>
							)}
						</For>
					</div>
				</div>
			</div>
		</section>
	);
};

const SkillItem = (props: {
	href: string;
	name: string;
	logo: (props: { class: string }) => JSX.Element;
	logoClass?: string;
}) => (
	<a
		href={props.href}
		target="_blank"
		rel="noopener"
		class="w-24 flex flex-col items-center gap-2 p-4 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors duration-300 ease-in-out group"
		title={props.name}
	>
		{props.logo({
			class: clsx(
				"w-10 h-10 object-contain grayscale group-hover:grayscale-0 transition-colors duration-300 ease-in-out",
				props.logoClass,
			),
		})}
		<span class="min-h-[2rem] text-center text-xs leading-tight font-medium text-gray-600 dark:text-gray-400 group-hover:text-gray-900 dark:group-hover:text-gray-100 transition-colors duration-300 ease-in-out">
			{props.name}
		</span>
	</a>
);

const Availability = () => (
	<button
		type="button"
		title="Email Oscar"
		onClick={() => {
			window.location.href = `mailto:${profile.email}`;
		}}
		class="group relative flex w-full cursor-pointer items-start gap-2.5 border-0 bg-transparent py-1 pl-8 text-left focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-600 md:pl-12"
	>
		<span
			aria-hidden="true"
			class="absolute -left-1.25 top-3.5 h-2.5 w-2.5 -translate-y-1/2 rounded-full bg-emerald-500 ring-4 ring-white transition-transform duration-300 group-hover:scale-110 dark:ring-gray-900"
		/>
		<span class="flex min-w-0 flex-col gap-0.5">
			<span class="inline-flex items-center gap-1.5 text-[15px] font-semibold text-emerald-700 dark:text-emerald-400">
				Open to new work
				<IconArrowUpRight
					class="h-3.5 w-3.5 shrink-0 text-gray-400 opacity-0 transition-opacity duration-200 group-hover:opacity-100 group-focus-visible:opacity-100 [@media(hover:none)]:opacity-100 dark:text-gray-500"
					aria-hidden="true"
				/>
			</span>
			<span class="font-mono text-[10px] tracking-[0.12em] text-gray-400 uppercase dark:text-gray-500">
				Full-time or contract
			</span>
		</span>
	</button>
);

const Experience = () => {
	const [expanded, setExpanded] = createSignal(false);
	const [moreHeight, setMoreHeight] = createSignal(0);
	let moreRef: HTMLDivElement | undefined;

	onSettled(() => {
		if (!moreRef) return;

		const update = () => setMoreHeight(moreRef?.scrollHeight ?? 0);
		update();

		const observer = new ResizeObserver(update);
		observer.observe(moreRef);

		return () => observer.disconnect();
	});

	return (
		<section class="pb-8">
			<SectionTitle>Work Experience</SectionTitle>

			<div
				id="experience-list"
				class="relative border-l border-neutral-200 dark:border-neutral-700 ml-3"
			>
				<div class="space-y-12">
					<Show when={isOpenToWork()}>
						<Availability />
					</Show>
					<For each={experience.slice(0, 3)}>
						{(job) => <WorkExperienceItem job={job} />}
					</For>
				</div>

				<Show when={experience.length > 3}>
					<div
						id="experience-more"
						class="relative mt-12 overflow-hidden transition-[height] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
						style={{
							height: expanded()
								? moreHeight()
									? `${moreHeight()}px`
									: "auto"
								: "7rem",
						}}
						onFocusIn={() => {
							if (!expanded()) setExpanded(true);
						}}
					>
						<div ref={moreRef} class="flex flex-col gap-12">
							<For each={experience.slice(3)}>
								{(job) => <WorkExperienceItem job={job} />}
							</For>
						</div>
						<div
							class={clsx(
								"pointer-events-none absolute inset-x-0 bottom-0 h-24 bg-linear-to-t from-white to-transparent transition-opacity duration-300 dark:from-gray-900",
								expanded() && "opacity-0",
							)}
						/>
					</div>

					<button
						type="button"
						aria-expanded={expanded() ? "true" : "false"}
						aria-controls="experience-more"
						onClick={() => {
							setExpanded((value) => !value);
						}}
						class="group relative flex w-full cursor-pointer items-center border-0 bg-transparent py-6 pl-8 text-left md:pl-12"
					>
						<span class="absolute left-0 top-1/2 flex h-5 w-5 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-neutral-200 bg-white text-neutral-500 transition-colors group-hover:border-neutral-300 group-hover:text-neutral-900 dark:border-neutral-700 dark:bg-gray-900 dark:text-neutral-400 dark:group-hover:border-neutral-600 dark:group-hover:text-neutral-100">
							<IconHeroiconsChevronDown20Solid
								class={clsx(
									"h-3 w-3 transition-transform duration-300",
									expanded() && "rotate-180",
								)}
								aria-hidden="true"
							/>
						</span>
						<span class="text-sm font-medium text-gray-500 transition-colors group-hover:text-gray-900 dark:text-gray-400 dark:group-hover:text-gray-100">
							{expanded() ? "Show less" : "Show all experience"}
						</span>
					</button>
				</Show>
			</div>
		</section>
	);
};

const WorkExperienceItem = (props: { job: ExperienceItem }) => (
	<div class="relative pl-8 md:pl-12 group">
		{/* Timeline dot */}
		<div class="absolute -left-1.25 top-2 h-2.5 w-2.5 rounded-full bg-neutral-300 dark:bg-neutral-600 ring-4 ring-white dark:ring-gray-900 group-hover:bg-neutral-900 dark:group-hover:bg-neutral-300 transition-colors duration-200"></div>

		<div class="group transition-transform duration-200 motion-safe:hover:translate-x-1">
			<div class="flex flex-col sm:flex-row sm:items-baseline sm:justify-between mb-2">
				<Show
					when={props.job.href}
					fallback={<h3 class="text-lg font-bold">{props.job.company}</h3>}
				>
					<a
						href={props.job.href}
						target="_blank"
						rel="noopener"
						class="group/link"
					>
						<h3
							class={clsx(
								"text-lg font-bold text-neutral-900 dark:text-neutral-100",
								props.job.companyClass,
							)}
						>
							<span class="inline-flex items-center gap-1">
								{props.job.company}
								<IconArrowUpRight
									class="h-3.5 w-3.5 shrink-0 text-gray-400 opacity-0 transition-opacity duration-200 group-hover/link:opacity-100 group-focus-visible/link:opacity-100 [@media(hover:none)]:opacity-100 dark:text-gray-500"
									aria-hidden="true"
								/>
							</span>
						</h3>
					</a>
				</Show>

				<span class="text-sm font-mono text-gray-500 dark:text-gray-400 tabular-nums">
					{formatExperiencePeriod(props.job)}
				</span>
			</div>
			<Show when={props.job.company !== "Freelance"}>
				<div class="text-md font-medium text-neutral-700 dark:text-neutral-300 mb-3">
					{props.job.position}
				</div>
			</Show>
			<p class="text-neutral-600 dark:text-neutral-400 leading-relaxed text-sm mb-4">
				{props.job.description()}
			</p>
			<Show when={props.job.technologies}>
				{(technologies) => (
					<div class="flex flex-wrap gap-3 mt-3 items-center">
						<For each={technologies()}>
							{(technology) =>
								technology === "split" ? (
									<WorkExperienceItemTechnologySplit />
								) : (
									<WorkExperienceItemTechnology
										name={technology.name}
										logo={technology.logo}
									/>
								)
							}
						</For>
					</div>
				)}
			</Show>
		</div>
	</div>
);

const WorkExperienceItemTechnology = (props: {
	name: string;
	logo: (props: { class: string }) => JSX.Element;
}) => (
	<div class="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700">
		{props.logo({ class: "w-4 h-4" })}
		<span class="text-xs font-medium text-gray-700 dark:text-gray-300 text-nowrap">
			{props.name}
		</span>
	</div>
);

const WorkExperienceItemTechnologySplit = () => (
	<div class="w-px h-4 bg-gray-300 dark:bg-gray-600"></div>
);

const Contact = () => (
	<section class="pb-8 mt-4">
		<div class="prose prose-gray max-w-none text-gray-600 dark:text-gray-400 leading-relaxed text-md">
			<p>
				If you'd like to work together or chat, email me at{" "}
				<button
					type="button"
					class="cursor-pointer hover:underline"
					onClick={(e) => {
						window.location.href = `mailto:${e.currentTarget.textContent.replace(" at ", "@")}`;
					}}
				>
					oscar at otbeaumont.me
				</button>
			</p>
		</div>
	</section>
);

/** `46451048` reads as `46.5M`, so the stats stay narrow on small screens. */
function formatCount(count: number) {
	if (count >= 1_000_000_000) return `${(count / 1_000_000_000).toFixed(1)}B`;
	if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
	if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
	return String(count);
}

/** `5400000` reads as `1h ago`, or `just now` under a minute. */
function formatAgo(milliseconds: number) {
	const minutes = Math.floor(milliseconds / 60_000);
	if (minutes < 1) return "just now";
	if (minutes < 60) return `${minutes}m ago`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours}h ago`;
	return `${Math.floor(hours / 24)}d ago`;
}

function OpenSource(props: { stats: Accessor<OpenSourceStats> }) {
	const stats = props.stats;
	const [now] = createDateNow(60_000);

	return (
		<Show when={stats().crates || stats().npm || stats().github}>
			<section class="pb-8">
				<div class="mb-4 flex items-baseline justify-between gap-4">
					<SectionTitle inline>By the numbers</SectionTitle>
					<Show when={stats().updatedAt}>
						{(updatedAt) => (
							<span
								class="font-mono text-[10px] tracking-[0.12em] text-gray-400 uppercase dark:text-gray-500"
								title="Refreshed from crates.io, npm and GitHub"
							>
								Updated {formatAgo(Math.max(0, now().getTime() - updatedAt()))}
							</span>
						)}
					</Show>
				</div>

				<div class="grid grid-cols-3 gap-x-3 sm:ml-6 sm:gap-x-6">
					<Show when={stats().crates}>
						{(crates) => (
							<OpenSourceStat
								href="https://crates.io/users/oscartbeaumont"
								icon={CratesIoLogo}
								accent="crates"
								label="crates.io"
								count={crates().total}
								detail="downloads"
								context={`${crates().crates} crates`}
								title={`${crates().total.toLocaleString("en-US")} downloads across ${crates().crates} crates on crates.io`}
								index={0}
							/>
						)}
					</Show>
					<Show when={stats().npm}>
						{(npm) => (
							<OpenSourceStat
								href="https://www.npmjs.com/~oscartbeaumont"
								icon={IconNpm}
								accent="npm"
								label="npm"
								count={npm().downloads}
								detail="downloads/yr"
								context={`${npm().packages} packages`}
								title={`${npm().downloads.toLocaleString("en-US")} downloads across ${npm().packages} npm packages in the last year`}
								index={1}
							/>
						)}
					</Show>
					<Show when={stats().github}>
						{(github) => (
							<OpenSourceStat
								href="https://github.com/oscartbeaumont?tab=repositories&sort=stargazers"
								icon={IconStar}
								accent="stars"
								label="GitHub"
								count={github().stars}
								detail="stars"
								context={`${github().repos} repos`}
								title={`${github().stars.toLocaleString("en-US")} stars across ${github().repos} repositories from oscartbeaumont, specta-rs and mattrax`}
								index={2}
							/>
						)}
					</Show>
				</div>
			</section>
		</Show>
	);
}

const COUNT_UP_DURATION = 1100;
/** How far down the window a stat can end and still count as already seen. */
const IN_PLAIN_VIEW = 0.85;

/**
 * Counts up from zero the first time the element scrolls into view. The
 * server renders the real number, so crawlers, readers without JavaScript and
 * anyone who prefers reduced motion only ever see that. A stat already in
 * plain view when the page hydrates is left alone, since zeroing it would
 * flash. One only peeking over the fold still counts up: on a desktop window
 * the section's top edge often starts just inside it.
 */
function createCountUp(
	target: Accessor<number>,
	element: () => HTMLElement | undefined,
	delay: number,
) {
	const [shown, setShown] = createSignal<number | null>(null);

	onSettled(() => {
		const node = element();
		if (isServer || !node) return;
		if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
		const rect = node.getBoundingClientRect();
		if (rect.bottom > 0 && rect.bottom <= innerHeight * IN_PLAIN_VIEW) return;

		setShown(0);
		let frame: number | undefined;
		const observer = new IntersectionObserver(
			(entries) => {
				// `isIntersecting` is true for any sliver, so a stat peeking over
				// the fold would count up before anyone scrolled to it.
				if (!entries.some((entry) => entry.intersectionRatio >= 0.5)) return;
				observer.disconnect();
				const start = performance.now() + delay;
				const step = (time: number) => {
					const progress = Math.min(
						1,
						Math.max(0, time - start) / COUNT_UP_DURATION,
					);
					if (progress >= 1) {
						setShown(null);
						return;
					}
					setShown(target() * (1 - (1 - progress) ** 3));
					frame = requestAnimationFrame(step);
				};
				frame = requestAnimationFrame(step);
			},
			{
				threshold: 0.5,
				rootMargin: `0px 0px -${(1 - IN_PLAIN_VIEW) * 100}% 0px`,
			},
		);
		observer.observe(node);

		return () => {
			observer.disconnect();
			if (frame !== undefined) cancelAnimationFrame(frame);
		};
	});

	return () => {
		const value = shown();
		return value === null ? target() : Math.round(value);
	};
}

/**
 * crates.io's Cargo pallet only exists as a full-colour raster, so it is
 * greyed out like the other stat icons and shows its colour on hover, the way
 * the logos under "What I use" do.
 */
const CratesIoLogo = (props: { class?: string }) => (
	<img
		src={cratesIoLogoUrl}
		alt=""
		class={clsx(
			props.class,
			// A touch larger than the glyph icons, whose artwork fills their box.
			"h-3.5! w-3.5! object-contain grayscale transition-[filter] duration-200 group-hover:grayscale-0",
		)}
	/>
);

const statAccentClass = {
	crates: "group-hover:text-[#F74C00]",
	npm: "group-hover:text-[#CB3837]",
	stars: "group-hover:text-amber-500 dark:group-hover:text-amber-400",
} as const;

const OpenSourceStat = (props: {
	href: string;
	icon: (props: { class?: string; "aria-hidden"?: "true" }) => JSX.Element;
	accent: keyof typeof statAccentClass;
	label: string;
	count: number;
	detail: string;
	/** Trailing detail that only fits beside `detail` on wider screens. */
	context?: string;
	title?: string;
	index: number;
}) => {
	let ref: HTMLAnchorElement | undefined;
	const shown = createCountUp(
		() => props.count,
		() => ref,
		props.index * 70,
	);

	return (
		<a
			ref={ref}
			href={props.href}
			target="_blank"
			rel="noopener"
			title={props.title}
			class="group flex min-w-0 flex-col border-l border-gray-200 pl-3 transition-colors sm:pl-4 duration-300 hover:border-gray-400 motion-safe:animate-[riseIn_0.5s_ease-out_backwards] dark:border-gray-800 dark:hover:border-gray-600"
			style={{ "animation-delay": `${props.index * 70}ms` }}
		>
			<span class="flex items-center gap-1.5 font-mono text-[10px] tracking-[0.12em] whitespace-nowrap text-gray-400 uppercase dark:text-gray-500">
				{props.icon({
					class: clsx(
						"h-3 w-3 shrink-0 transition-colors duration-200",
						statAccentClass[props.accent],
					),
					"aria-hidden": "true",
				})}
				{props.label}
			</span>
			<span class="mt-2 flex items-center gap-1 text-2xl leading-none font-semibold tracking-tight text-gray-900 tabular-nums sm:text-3xl dark:text-gray-100">
				{formatCount(shown())}
				<IconArrowUpRight
					class="hidden h-4 w-4 shrink-0 self-start text-gray-400 opacity-0 transition-opacity duration-200 group-hover:opacity-100 sm:block dark:text-gray-500"
					aria-hidden="true"
				/>
			</span>
			<span class="mt-1.5 text-[11.5px] leading-snug text-gray-500 sm:text-[12.5px] dark:text-gray-400">
				{props.detail}
				<Show when={props.context}>
					{(context) => (
						<span class="hidden text-gray-400 sm:inline dark:text-gray-500">
							{" "}
							· {context()}
						</span>
					)}
				</Show>
			</span>
		</a>
	);
};

function Footer() {
	const [date] = createDateNow();
	const currentYear = createMemo(() => date().getFullYear());

	return (
		<footer class="pt-8 border-t border-gray-200 dark:border-gray-700">
			<div class="flex flex-col sm:flex-row items-center justify-between gap-4">
				<p class="text-gray-500 dark:text-gray-400">
					© {currentYear()} Oscar Beaumont
				</p>

				<ThemeSwitcher />
			</div>
		</footer>
	);
}

export function ThemeSwitcher() {
	const [colorMode, setMode] = createSignal<"light" | "dark" | "system">(
		isServer
			? "system"
			: ((localStorage.getItem("kb-color-mode") as
					| "light"
					| "dark"
					| "system"
					| null) ?? "system"),
	);
	const setColorMode = (mode: "light" | "dark" | "system") => {
		localStorage.setItem("kb-color-mode", mode);
		document.documentElement.dataset.kbTheme =
			mode === "system"
				? matchMedia("(prefers-color-scheme: dark)").matches
					? "dark"
					: "light"
				: mode;
		setMode(mode);
	};
	const toggleColorMode = () =>
		setColorMode(
			colorMode() === "light"
				? "dark"
				: colorMode() === "dark"
					? "system"
					: "light",
		);

	return (
		<div class="flex space-x-2">
			<button
				type="button"
				onClick={toggleColorMode}
				class="p-2.5 rounded-lg bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors duration-200 border border-gray-200 dark:border-gray-700"
				title={`Theme: ${colorMode() === "light" ? "Light" : colorMode() === "dark" ? "Dark" : "System"} (click to cycle)`}
				aria-label={`Current theme: ${colorMode() === "light" ? "Light" : colorMode() === "dark" ? "Dark" : "System"}. Click to cycle themes.`}
			>
				{colorMode() === "light" ? (
					<IconHeroiconsSun20Solid class="w-4 h-4 text-gray-700 dark:text-gray-300" />
				) : (
					<IconHeroiconsMoon20Solid class="w-4 h-4 text-gray-700 dark:text-gray-300" />
				)}
			</button>
			<button
				type="button"
				onClick={() => setColorMode("system")}
				class="p-2.5 rounded-lg bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors duration-200 border border-gray-200 dark:border-gray-700"
				aria-label="Use system theme"
			>
				<IconHeroiconsComputerDesktop20Solid class="w-4 h-4 text-gray-700 dark:text-gray-300" />
			</button>
		</div>
	);
}
