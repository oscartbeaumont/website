import type { JSX } from "@solidjs/web";

import everyplayLogoUrl from "./assets/everyplay-logo.svg";
import imageUrl from "./assets/logo.jpeg";
import mattraxLogoUrl from "./assets/matrax-logo.png";
import moduleFederationLogoUrl from "./assets/module-federation-logo.svg";
import spectaLogoUrl from "./assets/specta-logo.png";
import {
	BesuLogo,
	FskLogo,
	GurafiLogo,
	KobalteLogo,
	RspcLogo,
	RuseLogo,
	SpectaLogo,
	TracingLogo,
	UiSdkLogo,
} from "./components/icons";

type Icon = (props: { class: string }) => JSX.Element;
type Logo = (props: { class?: string }) => JSX.Element;

export const profile = {
	name: "Oscar Beaumont",
	photo: imageUrl,
	role: "Software Engineer",
	location: "Perth, Western Australia",
	homeLocation: "Western Australia",
	locationHref: "https://maps.app.goo.gl/5F1tMoTEUg9WpGXW8",
	email: "oscar@otbeaumont.me",
	phone: "+61 475 424 548",
	website: "otbeaumont.me",
	github: {
		label: "github.com/oscartbeaumont",
		href: "https://github.com/oscartbeaumont",
	},
	linkedin: {
		label: "linkedin.com/in/oscartbeaumont",
		href: "https://linkedin.com/in/oscartbeaumont",
	},
	twitter: {
		label: "@oscartbeaumont",
		href: "https://twitter.com/oscartbeaumont",
	},
	/** Month the professional work history starts, as `YYYY-MM`. */
	careerStart: "2020-08",
	summary:
		"I'm a software engineer working mostly in Rust, TypeScript and Tauri. I've worked professionally since 2020 on desktop and web apps, GPU rendering and peer-to-peer networking.",
} as const;

/**
 * The resume's summary, closing with the crates.io total the homepage's open
 * source section shows. The total covers every crate published, so it is
 * credited to Specta and the rest rather than to Specta alone, and rounded
 * down so the claim stays true as written.
 */
export function resumeSummary(crateDownloads: number | undefined) {
	const openSource =
		crateDownloads === undefined
			? "I also maintain Specta and other open-source Rust crates."
			: `I also maintain Specta and other open-source Rust crates, with over ${formatDownloadsInWords(crateDownloads)} downloads on crates.io.`;
	return `${profile.summary} ${openSource}`;
}

/** `46451048` reads as `46 million`: rounded down, so "over" stays true. */
function formatDownloadsInWords(downloads: number) {
	if (downloads >= 1_000_000)
		return `${Math.floor(downloads / 1_000_000)} million`;
	if (downloads >= 1_000) return `${Math.floor(downloads / 1_000)} thousand`;
	return String(downloads);
}

export function yearsOfExperience(now = new Date()) {
	const [year, month] = profile.careerStart.split("-").map(Number);
	const months = (now.getFullYear() - year) * 12 + now.getMonth() + 1 - month;
	return Math.max(0, Math.floor(months / 12));
}

export type Social = {
	title: string;
	href: string;
	icon: Icon;
	iconClass: string;
	animation: string;
};

export const socials: Social[] = [
	{
		title: "GitHub",
		href: "https://github.com/oscartbeaumont",
		icon: IconLogosGithubIcon,
		iconClass: "brightness-0 group-hover:brightness-100 dark:invert w-5 h-5",
		animation: "motion-safe:animate-[fadeIn_0.3s_0s_both]",
	},
	{
		title: "Twitter",
		href: "https://twitter.com/oscartbeaumont",
		icon: IconLogosTwitter,
		iconClass:
			"brightness-0 group-hover:brightness-100 dark:invert dark:group-hover:invert-0 w-5 h-5",
		animation: "motion-safe:animate-[fadeIn_0.3s_0.2s_both]",
	},
	{
		title: "LinkedIn",
		href: "https://linkedin.com/in/oscartbeaumont",
		icon: IconLogosLinkedinIcon,
		iconClass:
			"brightness-0 group-hover:brightness-100 dark:invert dark:group-hover:invert-0 w-5 h-5",
		animation: "motion-safe:animate-[fadeIn_0.3s_0.4s_both]",
	},
	{
		title: "Blog",
		href: "https://dev.to/oscartbeaumont",
		icon: IconSimpleIconsDevdotto,
		iconClass:
			"brightness-0 group-hover:brightness-100 dark:invert dark:group-hover:invert-0 w-5 h-5",
		animation: "motion-safe:animate-[fadeIn_0.3s_0.6s_both]",
	},
];

export type Skill = {
	name: string;
	href: string;
	logo: Icon;
	/** Extra classes for the logo, e.g. to size a wordmark differently from an icon. */
	logoClass?: string;
	group: "Languages" | "Frontend" | "Desktop & mobile" | "Backend & platform";
	/** Whether it appears in the homepage marquee. */
	featured?: boolean;
	/** Whether it only appears in the homepage marquee, not the resume. */
	homepageOnly?: boolean;
};

export const skills: Skill[] = [
	{
		name: "TypeScript",
		href: "https://www.typescriptlang.org",
		logo: IconLogosTypescriptIcon,
		group: "Languages",
		featured: true,
	},
	{
		name: "Rust",
		href: "https://www.rust-lang.org",
		logo: IconVscodeIconsFileTypeRust,
		group: "Languages",
		featured: true,
	},
	{ name: "Go", href: "https://go.dev", logo: IconLogosGo, group: "Languages" },
	{
		name: "Python",
		href: "https://www.python.org",
		logo: IconLogosPython,
		group: "Languages",
	},

	{
		name: "SolidJS",
		href: "https://www.solidjs.com",
		logo: IconLogosSolidjsIcon,
		group: "Frontend",
		featured: true,
	},
	{
		name: "React",
		href: "https://react.dev",
		logo: IconLogosReact,
		group: "Frontend",
	},
	{
		name: "Svelte",
		href: "https://svelte.dev",
		logo: IconLogosSvelteIcon,
		group: "Frontend",
	},
	{
		name: "Next.js",
		href: "https://nextjs.org",
		logo: IconLogosNextjsIcon,
		group: "Frontend",
	},
	{
		name: "Tailwind CSS",
		href: "https://tailwindcss.com",
		logo: IconLogosTailwindcssIcon,
		group: "Frontend",
		featured: true,
	},
	{
		name: "TanStack Query",
		href: "https://tanstack.com/query",
		logo: IconSimpleIconsTanstack,
		group: "Frontend",
		featured: true,
	},
	{
		name: "Vite",
		href: "https://vitejs.dev",
		logo: IconLogosVitejs,
		group: "Frontend",
		featured: true,
	},
	{
		name: "Kobalte",
		href: "https://kobalte.dev",
		logo: KobalteLogo,
		group: "Frontend",
		featured: true,
		homepageOnly: true,
	},
	{
		name: "Playwright",
		href: "https://playwright.dev",
		logo: IconLogosPlaywright,
		group: "Frontend",
		featured: true,
		homepageOnly: true,
	},
	{
		name: "UI SDK",
		href: "https://ui-sdk.dev",
		logo: UiSdkLogo,
		logoClass: "w-16!",
		group: "Frontend",
		featured: true,
		homepageOnly: true,
	},

	{
		name: "Tauri",
		href: "https://tauri.app",
		logo: IconLogosTauri,
		group: "Desktop & mobile",
		featured: true,
	},
	{
		name: "Electron",
		href: "https://www.electronjs.org",
		logo: IconLogosElectron,
		group: "Desktop & mobile",
	},
	{
		name: "React Native",
		href: "https://reactnative.dev",
		logo: IconLogosReact,
		group: "Desktop & mobile",
	},
	{
		name: "wgpu",
		href: "https://wgpu.rs",
		logo: IconSimpleIconsWgpu,
		group: "Desktop & mobile",
	},

	{
		name: "tRPC",
		href: "https://trpc.io",
		logo: IconLogosTrpc,
		group: "Backend & platform",
		featured: true,
	},
	{
		name: "Drizzle ORM",
		href: "https://orm.drizzle.team",
		logo: IconCatppuccinDrizzleOrm,
		group: "Backend & platform",
		featured: true,
	},
	{
		name: "PlanetScale",
		href: "https://planetscale.com",
		logo: IconSimpleIconsPlanetscale,
		group: "Backend & platform",
		featured: true,
	},
	{
		name: "MySQL",
		href: "https://www.mysql.com",
		logo: IconLogosMysqlIcon,
		group: "Backend & platform",
		featured: true,
		homepageOnly: true,
	},
	{
		name: "PostHog",
		href: "https://posthog.com",
		logo: IconLogosPosthogIcon,
		group: "Backend & platform",
		featured: true,
	},
	{
		name: "Cloudflare",
		href: "https://www.cloudflare.com",
		logo: IconLogosCloudflareIcon,
		group: "Backend & platform",
		featured: true,
	},
	{
		name: "Effect",
		href: "https://effect.website",
		logo: IconLogosEffect,
		group: "Backend & platform",
		featured: true,
	},
	{
		name: "Tokio",
		href: "https://tokio.rs",
		logo: IconSimpleIconsTokio,
		group: "Backend & platform",
		featured: true,
	},
	{
		name: "tracing",
		href: "https://github.com/tokio-rs/tracing",
		logo: TracingLogo,
		group: "Backend & platform",
		featured: true,
		homepageOnly: true,
	},
	{
		name: "Docker",
		href: "https://www.docker.com",
		logo: IconLogosDockerIcon,
		group: "Backend & platform",
		featured: true,
	},
	{
		name: "PostgreSQL",
		href: "https://www.postgresql.org",
		logo: IconLogosPostgresql,
		group: "Backend & platform",
		featured: true,
	},
];

export const skillGroups = [
	"Languages",
	"Frontend",
	"Desktop & mobile",
	"Backend & platform",
] as const;

export type Technology = { name: string; logo: Icon };
export type ExperienceTechnology = Technology | "split";

export type Experience = {
	company: string;
	href?: string;
	position: string;
	/** Month employment started, as `YYYY-MM`. */
	start: string;
	/** Month employment ended, as `YYYY-MM`. Omit while still employed. */
	end?: string;
	/** Rich description used by the homepage. Lazy so SSR doesn't evaluate JSX at module scope. */
	description: () => JSX.Element;
	/** Condensed, plain-text achievements used by the resume. */
	highlights: string[];
	/** Extra technologies worth listing on the resume that don't have homepage chips. */
	resumeTech: string[];
	/** Colours the company name on hover on the homepage. */
	companyClass: string;
	technologies?: ExperienceTechnology[];
	logo?: string;
	logoClass?: string;
};

export const experience: Experience[] = [
	{
		company: "Zephyr Cloud",
		href: "https://zephyr-cloud.io",
		position: "Platform Engineer",
		start: "2026-06",
		end: "2026-11",
		description: () => (
			<>
				I built and maintained features for{" "}
				<a
					href="https://theaiplatform.app"
					target="_blank"
					rel="noopener"
					class="font-medium text-neutral-800 dark:text-neutral-200 hover:underline"
				>
					The AI Platform
				</a>
				, a communication app for teams and AI agents. I also used Module
				Federation to support miniapps inside the app.
			</>
		),
		highlights: [
			"Built and maintained features for The AI Platform, a communication app for teams and AI agents.",
		],
		resumeTech: [
			"TypeScript",
			"React",
			"Tauri",
			"Specta",
			"Module Federation",
			"Micro frontends",
		],
		companyClass: "group-hover:text-[#7C3AED]",
		technologies: [
			{ name: "TypeScript", logo: IconLogosTypescriptIcon },
			{ name: "React", logo: IconLogosReact },
			{ name: "Tauri", logo: IconLogosTauri },
			{
				name: "Specta",
				logo: (props) => <img src={spectaLogoUrl} alt="" class={props.class} />,
			},
			{
				name: "Module Federation",
				logo: (props) => (
					<img src={moduleFederationLogoUrl} alt="" class={props.class} />
				),
			},
		],
	},
	{
		company: "Cap.so",
		href: "https://cap.so",
		position: "Contractor (Full Stack)",
		start: "2025-07",
		end: "2025-11",
		description: () =>
			"Cap is an open-source screen recorder. I worked on the desktop app and web backend. I used shaders to render higher-quality cursors, moved the camera preview to native GPU rendering, built progress tracking for uploads and worked on measuring and improving their reliability. I also worked on a new full-screen recording overlay that lets users select a window directly on screen.",
		highlights: [
			"Worked on the desktop app and web backend of an open-source screen recorder with 27k+ GitHub stars.",
			"Used shaders to render higher-quality cursors and moved the camera preview to native GPU rendering.",
			"Built progress tracking for uploads and worked on measuring and improving their reliability.",
			"Worked on a new full-screen recording overlay that lets users select a window directly on screen.",
		],
		resumeTech: [
			"Tauri",
			"wgpu",
			"SolidJS",
			"Tailwind CSS",
			"Next.js",
			"PostHog",
		],
		companyClass: "group-hover:text-[#2663EB]",
		technologies: [
			{ name: "Tauri", logo: IconLogosTauri },
			{ name: "wgpu", logo: IconSimpleIconsWgpu },
			{ name: "Solid", logo: IconLogosSolidjsIcon },
			{ name: "Tailwind", logo: IconLogosTailwindcssIcon },
			{ name: "Next", logo: IconLogosNextjsIcon },
			{ name: "PostHog", logo: IconLogosPosthogIcon },
		],
	},
	{
		company: "CrabNebula",
		href: "https://crabnebula.dev",
		position: "Contractor (Full Stack)",
		start: "2025-04",
		end: "2025-06",
		description: () =>
			"I worked on open source and client projects, including a Tauri app that automates computer tasks through AI chat. I also ran Rust and Tauri training for a development team of 8 to 15 people, covering best practices and lessons from building large projects.",
		highlights: [
			"Worked on open source and client projects, including a Tauri app that automates computer tasks through AI chat.",
			"Trained 8 to 15 developers on Rust and Tauri best practices, sharing lessons from large projects.",
		],
		resumeTech: ["Rust", "Tauri", "TypeScript"],
		companyClass: "group-hover:text-[#99B6FF]",
	},
	{
		company: "Spacedrive",
		href: "https://spacedrive.com",
		position: "Founding Engineer (Full Stack)",
		start: "2022-05",
		end: "2024-05",
		description: () =>
			"Spacedrive is an open-source file manager. I helped build the desktop app, Rust core and peer-to-peer networking, and built the system for running the Rust core inside the React Native app, including the FFI layer.",
		highlights: [
			"Helped build the desktop app, Rust core and peer-to-peer networking for a file manager with 39k+ GitHub stars.",
			"Built the system for running the Rust core inside the React Native app, including the FFI layer.",
		],
		resumeTech: ["Rust", "Tauri", "React", "React Native", "Tailwind CSS"],
		companyClass:
			"group-hover:bg-linear-to-r from-violet-600 to-fuchsia-600 dark:from-violet-400 dark:to-fuchsia-400 hover:from-violet-500 hover:to-fuchsia-500 bg-clip-text group-hover:text-transparent",
		technologies: [
			{ name: "Tauri", logo: IconLogosTauri },
			{ name: "React", logo: IconLogosReact },
			{ name: "Tailwind", logo: IconLogosTailwindcssIcon },
			{ name: "React Native", logo: IconLogosReact },
		],
	},
	{
		company: "Freelance",
		position: "Full Stack Developer",
		start: "2020-08",
		end: "2022-05",
		description: () =>
			"I built several Windows device management (MDM) servers, including integrations with existing Apple MDM software. I also built an Electron and Svelte app for managing dashcams, using native code to extract media metadata, and a React interface for managing a telephony system with a Python FastAPI backend.",
		highlights: [
			"Built several Windows device management (MDM) servers, including integrations with existing Apple MDM software.",
			"Built an Electron and Svelte app for managing dashcams, using native code to extract media metadata.",
			"Built a React interface for managing a telephony system, working with a Python FastAPI backend.",
		],
		resumeTech: [
			"Go",
			"Windows",
			"Electron",
			"Svelte",
			"Next.js",
			"Tailwind CSS",
			"Python",
			"FastAPI",
		],
		companyClass:
			"group-hover:text-neutral-700 dark:group-hover:text-neutral-300",
		technologies: [
			{ name: "Windows", logo: IconLogosMicrosoftWindowsIcon },
			{ name: "Go", logo: IconLogosGo },
			"split",
			{ name: "Electron", logo: IconLogosElectron },
			{ name: "Svelte", logo: IconLogosSvelteIcon },
			"split",
			{ name: "Next", logo: IconLogosNextjsIcon },
			{ name: "Tailwind", logo: IconLogosTailwindcssIcon },
			{ name: "Python", logo: IconLogosPython },
			{ name: "FastAPI", logo: IconLogosFastapiIcon },
		],
	},
];

const MONTHS = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec",
] as const;

export function formatExperiencePeriod(job: Pick<Experience, "start" | "end">) {
	const format = (value: string) => {
		const [year, month] = value.split("-");
		return `${MONTHS[Number(month) - 1]} ${year}`;
	};

	return `${format(job.start)} - ${job.end ? format(job.end) : "Present"}`;
}

/**
 * The latest role is the one with the newest start date. A role without an
 * end date is current, so only advertise availability once it has ended.
 */
export function isOpenToWork() {
	const latest = experience.reduce<Experience | undefined>(
		(latest, job) => (!latest || job.start > latest.start ? job : latest),
		undefined,
	);

	return Boolean(latest?.end);
}

export type ProjectSubsection = {
	name: string;
	href: string;
	logo?: Logo;
	deprecated?: boolean;
	/** GitHub repository (`owner/name`) whose stars are shown when it has any. */
	repo?: string;
};

export type Project = {
	name: string;
	description: string;
	href: string;
	logo: string;
	logoClass?: string;
	/** 1 = headline project, 2 = secondary project. */
	tier?: 1 | 2;
	/** GitHub repository (`owner/name`) whose stars are shown when it has any. */
	repo?: string;
	links?: { href: string; title: string; icon: Icon }[];
	subsections?: ProjectSubsection[];
};

export const projects: Project[] = [
	{
		name: "Specta",
		description: "Rust crates for building better web apps",
		href: "https://specta.dev",
		logo: spectaLogoUrl,
		tier: 1,
		links: [
			{
				href: "https://discord.com/invite/JgqH8b4ycw",
				title: "Discord",
				icon: IconLogosDiscordIcon,
			},
			{
				href: "https://github.com/specta-rs",
				title: "GitHub",
				icon: IconLogosGithubIcon,
			},
		],
		subsections: [
			{
				name: "specta",
				href: "https://github.com/specta-rs/specta",
				logo: SpectaLogo,
				repo: "specta-rs/specta",
			},
			{
				name: "tauri-specta",
				href: "https://github.com/specta-rs/tauri-specta",
				logo: IconLogosTauri,
				repo: "specta-rs/tauri-specta",
			},
			{
				name: "tauri-plugin-midi",
				href: "https://github.com/specta-rs/tauri-plugin-midi",
				logo: IconSimpleIconsMidi,
				repo: "specta-rs/tauri-plugin-midi",
			},
			{
				name: "gurafi",
				href: "https://github.com/specta-rs/gurafi",
				logo: GurafiLogo,
				repo: "specta-rs/gurafi",
			},
			{
				name: "fsk",
				href: "https://github.com/specta-rs/fsk",
				logo: FskLogo,
				repo: "specta-rs/fsk",
			},
			{
				name: "besu",
				href: "https://github.com/specta-rs/besu",
				logo: BesuLogo,
				repo: "specta-rs/besu",
			},
			{
				name: "ruse",
				href: "https://github.com/specta-rs/ruse",
				logo: RuseLogo,
				repo: "specta-rs/ruse",
			},
			{
				name: "rspc",
				href: "https://github.com/specta-rs/rspc",
				logo: RspcLogo,
				deprecated: true,
				repo: "specta-rs/rspc",
			},
		],
	},
	{
		name: "Mattrax",
		description:
			"Manage all your Windows, Apple and Android devices from one simple dashboard",
		href: "https://mattrax.app",
		logo: mattraxLogoUrl,
		logoClass: "dark:invert",
		tier: 2,
		repo: "mattrax/Mattrax",
		links: [
			{
				href: "https://discord.gg/WPBHmDSfAn",
				title: "Discord",
				icon: IconLogosDiscordIcon,
			},
			{
				href: "https://github.com/mattrax",
				title: "GitHub",
				icon: IconLogosGithubIcon,
			},
		],
	},
	{
		name: "Everyplay",
		description: "Music listening stats, history and backup",
		href: "https://everyplay.otbeaumont.me",
		logo: everyplayLogoUrl,
		tier: 2,
		repo: "oscartbeaumont/everyplay",
		links: [
			{
				href: "https://github.com/oscartbeaumont/everyplay",
				title: "GitHub",
				icon: IconLogosGithubIcon,
			},
		],
	},
];

/**
 * Every GitHub repository the homepage draws star counts from: projects and
 * their subsections. Zero-star repos are fetched too, so the first star on one
 * needs no data change.
 */
export const starRepos = [
	...new Set(
		projects
			.flatMap((project) => [
				project.repo,
				...(project.subsections?.map((subsection) => subsection.repo) ?? []),
			])
			.filter((repo): repo is string => Boolean(repo)),
	),
];

export type OpenSourceProject = {
	name: string;
	description: string;
	/** Its address, or rounded-down adoption figures checked by hand in December 2026. */
	detail?: string;
};

/** Open source work listed on the resume, most widely used first. */
export const openSource: OpenSourceProject[] = [
	{
		name: "specta",
		description: "Exports Rust types to TypeScript and other languages.",
		detail: "10M+ downloads, 660+ GitHub stars",
	},
	{
		name: "tauri-specta",
		description: "Type-safe Tauri commands for TypeScript frontends.",
		detail: "2.7M+ downloads, 820+ GitHub stars",
	},
	{
		name: "rspc",
		description: "End-to-end type-safe APIs for Rust and TypeScript.",
		detail: "100k+ downloads, 1.3k+ GitHub stars",
	},
	{
		name: "Everyplay",
		description: "Music listening stats, history and backup.",
		detail: "everyplay.otbeaumont.me",
	},
	{
		name: "Tauri",
		description: "Working Group member.",
	},
];

export type Education = {
	qualification: string;
	institution: string;
	period: string;
	location: string;
};

export const education: Education[] = [
	{
		qualification: "Western Australian Certificate of Education (WACE)",
		institution: "Bunbury Cathedral Grammar School",
		period: "2020",
		location: "Bunbury, WA",
	},
];

export type Award = {
	title: string;
	year: string;
};

export const awards: Award[] = [
	{ title: "ADF Future Innovators Award", year: "2020" },
];
