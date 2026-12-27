// Prints the resume from a running dev server to the PDF served by its
// "Download PDF" link. Run it again whenever the resume changes.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const url = process.argv[2] ?? "http://localhost:5173/resume";
const chrome =
	process.env.CHROME_PATH ??
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const output = fileURLToPath(
	new URL("../public/oscar-beaumont-resume.pdf", import.meta.url),
);

const response = await fetch(url);
if (!response.ok) throw new Error(`${url} returned ${response.status}`);

const profileDir = mkdtempSync(join(tmpdir(), "resume-pdf-"));
try {
	execFileSync(chrome, [
		"--headless=new",
		"--no-first-run",
		"--virtual-time-budget=8000",
		`--user-data-dir=${profileDir}`,
		"--no-pdf-header-footer",
		`--print-to-pdf=${output}`,
		url,
	]);
} finally {
	rmSync(profileDir, { recursive: true, force: true });
}

const pages =
	readFileSync(output, "latin1").match(/\/Type\s*\/Page\b/g)?.length ?? 0;
if (pages !== 1)
	throw new Error(`Expected a one page resume, but it has ${pages} pages`);

console.log(`Wrote ${output}`);
