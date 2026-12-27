import { Meta, Title } from "@solidjs/meta";
import "@fontsource-variable/inter";
import { For, type ParentProps, Show } from "solid-js";

import {
	awards,
	education,
	experience,
	formatExperiencePeriod,
	openSource,
	profile,
	skillGroups,
	skills,
} from "../../resume-data";

const contacts = [
	{
		label: profile.email,
		href: `mailto:${profile.email}`,
		icon: IconHeroiconsEnvelope,
	},
	{
		label: profile.phone,
		href: `tel:${profile.phoneHref}`,
		icon: IconHeroiconsPhone,
	},
	{
		label: profile.website,
		href: profile.websiteHref,
		icon: IconHeroiconsGlobeAlt,
	},
	{
		label: "oscartbeaumont",
		title: "GitHub: oscartbeaumont",
		href: profile.github.href,
		icon: IconLogosGithubIcon,
	},
	{
		label: "oscartbeaumont",
		title: "LinkedIn: oscartbeaumont",
		href: profile.linkedin.href,
		icon: IconLogosLinkedinIcon,
	},
];

const linkClass =
	"no-underline hover:text-sky-800 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-800";

export default function Resume() {
	return (
		<div class="min-h-screen scheme-light bg-slate-100 font-[Inter_Variable,ui-sans-serif,system-ui,sans-serif] text-slate-900 antialiased sm:px-5 sm:py-7 print:min-h-0 print:bg-white print:p-0">
			<Title>Oscar Beaumont — Resume</Title>
			<Meta
				name="description"
				content="Resume for Oscar Beaumont, a software engineer from Western Australia."
			/>

			<div class="mx-auto flex w-full max-w-[794px] items-center justify-between gap-4 px-5 py-3 sm:px-0 sm:pt-0 print:hidden">
				<a class={`text-sm font-medium text-slate-600 ${linkClass}`} href="/">
					← {profile.website}
				</a>
				<a
					class="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white no-underline transition-colors hover:bg-sky-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-800"
					href="/oscar-beaumont-resume.pdf"
					download
				>
					Download PDF
				</a>
			</div>

			<main
				id="resume"
				class="mx-auto w-full max-w-[794px] bg-white px-5 py-8 text-sm leading-normal wrap-break-word shadow-sm sm:min-h-[1123px] sm:px-12 sm:py-8 sm:text-[0.78125rem] sm:leading-[1.4] print:min-h-0 print:shadow-none"
			>
				<header>
					<h1 class="text-3xl leading-tight font-bold sm:text-4xl">
						{profile.name}
					</h1>
					<p class="mt-0.5 text-base font-medium text-sky-800">
						{profile.role} · {profile.location}
					</p>
					<ul class="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-slate-600 sm:text-xs min-[840px]:justify-between min-[840px]:gap-x-2 print:justify-between print:gap-x-2">
						<For each={contacts}>
							{(contact) => (
								<li>
									<a
										class={`inline-flex items-center gap-1.5 ${linkClass}`}
										href={contact.href}
										title={contact.title}
										aria-label={contact.title}
									>
										{contact.icon({
											class: "size-3.5 shrink-0",
											"aria-hidden": "true",
										})}
										{contact.label}
									</a>
								</li>
							)}
						</For>
					</ul>
					<p class="mt-3 text-pretty text-slate-700">{profile.summary}</p>
				</header>

				<Section title="Experience">
					<div class="flex flex-col gap-4 sm:gap-2.5">
						<For each={experience}>
							{(job) => (
								<article class="break-inside-avoid">
									<div class="flex flex-col sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
										<h3>
											<span class="font-semibold">{job.company}</span>
											<span class="text-slate-600">, {job.position}</span>
										</h3>
										<p class="shrink-0 text-slate-600 tabular-nums sm:text-xs">
											{formatExperiencePeriod(job)}
										</p>
									</div>
									<ul class="mt-1 list-disc space-y-0.5 pl-4 marker:text-slate-400">
										<For each={job.highlights}>
											{(highlight) => <li>{highlight}</li>}
										</For>
									</ul>
									<p class="mt-1 pl-4 text-xs text-slate-600">
										{job.resumeTech.join(", ")}
									</p>
								</article>
							)}
						</For>
					</div>
				</Section>

				<Section title="Open source">
					<ul class="flex flex-col gap-2 min-[840px]:gap-0.5 print:gap-0.5">
						<For each={openSource}>
							{(project) => (
								<li class="min-[840px]:grid min-[840px]:grid-cols-[6.5rem_minmax(0,1fr)_auto] min-[840px]:items-baseline min-[840px]:gap-x-3 print:grid print:grid-cols-[6.5rem_minmax(0,1fr)_auto] print:items-baseline print:gap-x-3">
									<a class={`font-semibold ${linkClass}`} href={project.href}>
										{project.name}
									</a>
									<p>{project.description}</p>
									<Show when={project.reach}>
										<p class="text-xs text-slate-600">{project.reach}</p>
									</Show>
								</li>
							)}
						</For>
					</ul>
				</Section>

				<Section title="Skills">
					<dl class="flex flex-col gap-2 sm:gap-0.5">
						<For each={skillGroups}>
							{(group) => (
								<div class="sm:grid sm:grid-cols-[8.5rem_minmax(0,1fr)] sm:gap-x-3">
									<dt class="font-semibold">{group}</dt>
									<dd>
										{skills
											.filter(
												(skill) => skill.group === group && !skill.homepageOnly,
											)
											.map((skill) => skill.name)
											.join(", ")}
									</dd>
								</div>
							)}
						</For>
					</dl>
				</Section>

				<Section title="Education and awards">
					<ul class="flex flex-col gap-2 sm:gap-0.5">
						<For each={education}>
							{(item) => (
								<li class="flex items-baseline justify-between gap-4">
									<span>
										<span class="font-semibold">{item.institution}</span>
										<span class="text-slate-600">
											, {item.qualification}, {item.location}
										</span>
									</span>
									<span class="text-slate-600 sm:text-xs">{item.period}</span>
								</li>
							)}
						</For>
						<For each={awards}>
							{(award) => (
								<li class="flex items-baseline justify-between gap-4">
									<span class="font-semibold">{award.title}</span>
									<span class="text-slate-600 sm:text-xs">{award.year}</span>
								</li>
							)}
						</For>
					</ul>
				</Section>
			</main>
		</div>
	);
}

function Section(props: ParentProps<{ title: string }>) {
	return (
		<section class="mt-5 sm:mt-4">
			<h2 class="mb-2 break-after-avoid border-b border-slate-200 pb-1 text-base font-semibold text-sky-800 sm:text-sm">
				{props.title}
			</h2>
			{props.children}
		</section>
	);
}
