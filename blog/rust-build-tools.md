---
title: Tired of Slow Rust Builds? I Tested 226 Tools to Fix Them
---

<!--
DRAFT NOTES (delete before publishing)
- Research was gathered by ~240 automated subagent runs (DeepSeek V4.1 Flash) that read READMEs, source, issue trackers and discussion threads for 226 tools. Every GitHub repo linked here was confirmed to exist via the GitHub API on 2026-12-08, but numbers, issue references and benchmark claims are as reported by the agents and should be spot-checked before publishing, especially anything quoted directly.
- The Cargo build cache section (category 7) was researched by a separate DeepSeek V4.1 Flash run on 2026-12-14, which verified flag names with `cargo -Z help` on nightly-2026-12-11 and ran the "delete target/, itoa recompiles" test itself. Raw notes with sources: /private/tmp/claude-501/-Users-oscar-Documents-documents/a4ca8667-e0f1-4975-b1ae-4cf111253c95/scratchpad/cargo-cas-research.md. Spot-check PR numbers before publishing. The prototype benchmarks (12m59s → 3m27s, Alacritty worktrees) are pre-merge numbers from cargo#5931.
- The appendix has 227 entries (the 226 researched + -Zshared-object-storage). Title still says 226.
- Raw per-tool research (JSON, one file per tool) lives in the session scratchpad: rust-build-tools/tools/*.json
- smeltr (specta-rs/smeltr) is your own project. It's listed in the catalogue neutrally; decide whether to disclose/expand.
- Star counts and dates are as of 2026-12-08.
- Tweet lead-ins were written without seeing the tweet contents. Check they still land.
-->

I've been writing Rust for a long time. I love its strict type system and its runtime performance, and it's become my go-to language for pretty much everything.

Working on both personal and professional projects, I've watched compile times on a few too many codebases blow up past the point where anyone was happy with them. Rust's compile times have been the language's most consistent complaint for a decade, and in my experience the complaint is earned.

Coding agents have made this so much worse. Agents love spinning up fresh checkouts, and every checkout gets its own `target` directory. It's now normal for me to free up _half my disk_ just by hunting down stray `target` directories.

My SSD has opinions about this:

{% embed https://x.com/oscartbeaumont/status/2092115821749563849 %}

Back in 2021 I worked on a file explorer with 45-second compile times, and even that made the feedback loop painful. Earlier this year I worked on an app with **five-minute** compile times.

AI has made writing code cheap. But when a project takes minutes to compile, it's hard for an agent to test its own work and iterate on ideas. Those are exactly the things I want the agent doing so I don't have to. My job is now mostly reviewing, steering and applying taste. Even with agents running in the background, I want changes to land quickly so I can keep the context in my head and spend my time on the "no, not like that" instead of watching a progress bar.

So what can we do about it? I'm clearly not the only one feeling this, because the community has responded with a flood of new tools:

{% embed https://x.com/carllerche/status/2130352678610010230 %}

In this post I'll look at all of them and compare their designs, trade-offs and claimed performance, so you can work out which ones are worth trying on your own codebase. I'll start with where build time actually goes and why Rust is an unusually hostile language to build tooling for. Then I'll walk through every category of tool: what each one does, how much you should trust it, and when it's worth reaching for.

If you just want the answer, skip to [Choosing a tool](#choosing-a-tool).

## How I investigated

There are a _lot_ of these tools, many of them only weeks old, so I did what any reasonable person in 2026 would do and threw agents at the problem.

{% embed https://x.com/oscartbeaumont/status/2130195072239194582 %}

Around 240 subagent runs read the README, source code, issue tracker and discussion threads for each tool, and wrote up how it works, what it claims and where it breaks. That turned up **226 tools, flags and services**, which I grouped by mechanism rather than by marketing.

A few caveats before we start:

- **Benchmarks are the authors' own** unless I say otherwise. Nobody benchmarks build tools on the same machine with the same project, so treat the numbers as "what this tool is good at", not as a leaderboard.
- **Star counts and dates** are from the GitHub API on 2026-12-08.
- **Many of these tools are very new.** I've tried to say so when a project is days old or has a single author.

---

## The problem

### Where the time goes

A `cargo build` is a graph of _units_: one per crate, per profile and per target, plus one to compile each build script and one to run it. Each rustc invocation goes through roughly three phases:

1. **Frontend:** parsing, macro expansion (including running proc-macros), name resolution, type checking, trait solving, borrow checking and MIR construction. Historically single-threaded within each rustc process.
2. **Codegen:** monomorphisation (stamping out a copy of every generic function for every concrete type it's used with), then lowering to LLVM IR and running LLVM. Parallelised across _codegen units_ within a crate.
3. **Link:** the final binary (plus every test binary and every proc-macro dylib) is linked by an external linker, which also has to shuffle around huge amounts of debug info.

Cargo adds crate-level parallelism and _pipelining_: a dependent crate can start type-checking as soon as its dependency's `.rmeta` metadata exists, before the dependency's codegen finishes. rustc adds incremental compilation within a crate via its query system.

Which phase dominates depends entirely on what you're doing. **This is the most important thing to understand before choosing a tool:**

- **Cold build** (fresh clone, fresh CI runner). Dominated by compiling hundreds of third-party crates: codegen, build scripts and proc-macros. _Helped by:_ shared or remote caches, faster codegen backends, fewer dependencies.
- **Edit-compile loop.** Dominated by recompiling the crate you edited, re-checking its dependents and relinking. _Helped by:_ a faster linker, less debuginfo, Cranelift, smaller crates, hot-patching.
- **No-op build.** Dominated by Cargo's own freshness checks and process overhead. _Helped by:_ daemons, better freshness checks.
- **New worktree or branch switch.** Everything rebuilds because `target/` is per-checkout and the paths differ. _Helped by:_ path-normalising caches, cloning target dirs, shared build dirs.
- **CI.** Cold builds plus cache upload and download. _Helped by:_ remote caches, hermetic build systems, Docker layer tricks.
- **`cargo check` in your editor.** Frontend only. _Helped by:_ the parallel frontend, fewer proc-macros, smaller crates.

A tool that's transformative in one scenario can make another worse. sccache does nothing for the edit loop (it can't cache the crate you just edited) and makes cold builds _slower_ when it misses. Buck2 gives you remote execution but usually has a worse local edit loop than Cargo. Hot-patching gets you sub-second iteration but no artifact you can ship.

Most of the confusion in this space comes from benchmarks that measure one scenario being marketed as if they applied to all of them.

### Why it got worse in 2026

Three things compounded:

- **Agents use worktrees.** Parallel coding agents each want their own checkout. Cargo's `target/` is per-checkout, and its cache keys contain enough path information that a second worktree of the _same commit_ rebuilds everything from scratch. A big share of the 2026 tools in this post exist purely to fix this one problem.
- **Agents are sensitive to build time.** A human tolerates a 40-second rebuild by checking Slack. An agent loop that runs `cargo test` 200 times an hour turns build latency straight into wall-clock time and token cost.
- **Agents can write build tools.** Many of the tools below were written largely by coding agents in days or weeks: 100k+ line codebases with one human author, a few weeks of history and a handful of stars. Some are seriously engineered. Some are scaffolding with an ambitious README. The same thing that created the demand also created the supply.

---

## Why build tooling for Rust is hard

Before looking at the tools, it's worth being precise about _why_ this is hard. Nearly every tool below lives or dies on how it handles these nine problems. Once you know them, you can read any build tool's README and quickly spot where it's cutting corners.

### 1. The unit of compilation is the crate, and crates are big

rustc compiles a whole crate at a time. Change one private function body and the crate's _SVH_ (Strict Version Hash) changes. By default, that means every downstream crate re-runs at least its frontend, even though nothing it can see has changed.

C and C++ have translation units and headers that let builds stop early. Rust has neither. Incremental compilation helps _within_ a crate, but its state is local, tied to paths and can't be shared.

This is why there's a Rust Project goal called [Relink, Don't Rebuild](https://goals.rust-lang.org/2026/relink-dont-rebuild.html), and why several new toolchains (blaze, rustd, Relax) abandon crate granularity entirely in favour of caching individual functions.

### 2. Generics put code in the wrong crate

`Vec<MyType>::push` isn't compiled in `alloc`. It's compiled in _your_ crate, the first time you use it with `MyType`. Every crate that uses `HashMap<String, Foo>` gets its own copy unless `-Zshare-generics` deduplicates it, and that only works against a common ancestor. This means:

- Codegen cost lands downstream, often at the very end of the dependency graph, where it serialises the build.
- Changing a generic function in a leaf library invalidates machine code in every consumer.
- You can't cache compiled code by "the crate that defined it". You have to cache by "the crate that instantiated it", which depends on both crates' contents.
- Tools that want per-function caching need a stable identity for each monomorphised instance, independent of where it was instantiated. rustd does exactly this ("compile it from the point of view of the crate its name mentions").

The Rust Project's [polymorphization goal](https://goals.rust-lang.org/2026/polymorphization.html) attacks this from the compiler side by merging instances with identical layouts. It's still a draft and doesn't handle `TypeId` correctly yet.

### 3. Absolute paths leak into everything

rustc bakes absolute source paths into `file!()`, panic locations, `#[track_caller]` locations, debuginfo and incremental state. `CARGO_MANIFEST_DIR` and `OUT_DIR` are absolute, and proc-macros commonly read `CARGO_MANIFEST_DIR` to find files.

So the same crate compiled in `~/repo` and `~/repo-worktree-2` produces _different bytes_. Every dependent that hashes its inputs then gets a cache miss too, and the misses cascade down the graph.

Tools deal with this in one of three ways, and each has a cost:

- **Remap paths** with `--remap-path-prefix` to a placeholder like `/forge-workspace`. Cache hits now work across checkouts, but panics, backtraces and `file!()` show fake paths, debuggers need a source map, and snapshot tests that print paths change. Forge, flint and mbx's opt-in `share_workspace_root` take this route.
- **Normalise paths only in the cache key**, but restore artifacts that still contain the original checkout's paths. Debuginfo then points into a different worktree, which may no longer exist. This is mbx's default.
- **Make the paths identical** by always building in the same place, using bind mounts and mount namespaces (ferry), symlinked target dirs (cargo-slot) or containers (supergreen, Nix). Correct, but platform-limited and operationally heavy.

### 4. Build scripts are arbitrary programs

`build.rs` can read any file or environment variable, hit the network, shell out to `git`, check the time or detect your CPU. Cargo only knows what the script _declares_ through `cargo:rerun-if-changed` and `rerun-if-env-changed`, and lots of scripts under-declare.

A tool that caches build script _outputs_ (mbx, kache, Tuist, corgi) is betting those declarations are complete. mbx's own docs list inputs it can't see, like `git describe` output, dirty flags and build timestamps. A tool that _doesn't_ cache build scripts leaves a big chunk of every cold build uncached.

Build scripts also inject `cargo:rustc-cfg` and `cargo:rustc-env` into the crate's compilation, so their output is an input to every compile of that crate.

### 5. C dependencies drag in a second toolchain

`-sys` crates compile C and C++ with the `cc` crate, `cmake` or `bindgen` (which links libclang). Now your cache key needs the C compiler's identity, the include path order (to catch header shadowing), `-march=native`, `__DATE__`/`__TIME__`, SDK versions and any system libraries `pkg-config` found.

Most Rust-specific caches either wrap `CC`/`CXX` as well (mbx, kache, smeltr, Forge) or skip crates with native links entirely. Every new compiler (blaze, rustd, Relax) still shells out to the system `cc` for these. `ring`, `aws-lc-rs` and `openssl-sys` turn up again and again in issue trackers as the crates that break things.

### 6. Proc-macros are untracked code running inside the compiler

A proc-macro is a dylib loaded into rustc that can do anything it likes: read files (sqlx talks to a database, include-dir reads a whole directory tree), read env vars or keep global state. None of that appears in rustc's dep-info, which causes problems everywhere:

- Compiler caches can't see a proc-macro's file reads, so changing a `.sql` file can give you a stale cache hit. sccache documents this explicitly.
- `-Zcache-proc-macros`, which caches derive expansions in incremental state, is documented as unsound by design. One impure derive anywhere gives you a stale build, not an error.
- Alternative codegen backends struggle to compile proc-macros, because rustc must load them with the host's ABI and unwinding. Forge and flint leave them on LLVM by default.
- Proc-macros and everything they depend on (`syn`, `quote`, `proc-macro2`) are compiled for the host, usually in the dev profile at `opt-level = 0`. Heavy macro use means running unoptimised `syn` over your entire codebase. That's why `[profile.dev.build-override] opt-level = 3` sometimes helps, and why dtolnay built watt.

### 7. Cargo's semantics are richer than they look

Anything that reimplements or wraps Cargo has to deal with:

- **Feature unification.** Building `-p foo` and then `-p bar` can enable different feature sets of a shared dependency, so it gets compiled twice. Whether a cache can share artifacts depends on whether it keys on the unified feature set.
- **Freshness based on mtimes.** Cargo decides whether a local crate is dirty by comparing file modification times against dep-info. `git checkout` sets mtimes to "now", so a restored `target/` looks stale. A whole micro-category of tools (cargo-hold, timelord, cargo-seed, cargo-warm, ferry) exists just to fake mtimes. `-Zchecksum-freshness` fixes this upstream, but it makes no-op builds slower and is still nightly-only.
- **Private on-disk formats.** Fingerprints, unit hashes and directory layout aren't a stable API. Cinder, flint's replay mode and hurry all broke when Cargo changed its layout or removed `--build-plan` (Cargo 1.93). Tools that read Cargo's internals are on a six-week treadmill, chasing every Cargo release.
- **There's only one `RUSTC_WRAPPER` slot.** sccache, kache, mbx, cargo-rail and stow all want it, so you can only use one.

### 8. rustc's internals are unstable, and so is its ABI

Anything that plugs into rustc (codegen backends, custom drivers like cargo-rail's, MIR rewriting like cargo-slicer) uses `rustc_private` and has to match one exact nightly. Forge and flint ship plugins for two or three specific toolchains and set `RUSTC_BOOTSTRAP=1` on stable.

rustd goes further and links its own code into rustc-produced objects, so it has to agree with rustc on symbol mangling, type layout, vtable layout and `TypeId` hashing. It's pinned to exactly Rust 1.99.0.

And every Rust release, every six weeks, invalidates every compiler cache at once.

### 9. Caches are a supply-chain attack surface

A shared cache that hands back compiled code for a given hash has to be trusted as much as your compiler. Most caches here verify _integrity_ (the blob matches its digest), but almost none verify _provenance_ (the blob was actually built from the inputs the key claims). Anyone with write access can store arbitrary code under a key they computed.

This matters a lot for CI caches that accept writes from pull requests. stow (a public cache with keyless signing) and mbx-cache (OIDC-scoped write grants) are the only ones that take this seriously.

---

## The categories

I've grouped the 226 items into fifteen families by _mechanism_, ordered roughly from "free and safe" to "replace your compiler":

1. [Configuration and first-party knobs](#1-configuration-and-first-party-knobs)
2. [Shrinking the dependency graph](#2-shrinking-the-dependency-graph)
3. [Faster linkers](#3-faster-linkers)
4. [Alternative codegen backends](#4-alternative-codegen-backends)
5. [Compiler caches (`RUSTC_WRAPPER`)](#5-compiler-caches-rustc_wrapper)
6. [Worktree and target-dir sharing](#6-worktree-and-target-dir-sharing)
7. [Cargo's own build cache (nightly)](#7-cargos-own-build-cache-nightly)
8. [Cargo replacements with content-addressed stores](#8-cargo-replacements-with-content-addressed-stores)
9. [CI caching](#9-ci-caching)
10. [Hermetic build systems (Bazel, Buck2, Nix)](#10-hermetic-build-systems)
11. [Remote and distributed execution](#11-remote-and-distributed-execution)
12. [Compiler changes in rustc itself](#12-compiler-changes-in-rustc-itself)
13. [New compilers and compiler daemons](#13-new-compilers-and-compiler-daemons)
14. [Hot reloading and dynamic linking](#14-hot-reloading-and-dynamic-linking)
15. [Everything else](#15-everything-else)

Every tool, with links, is listed in the [appendix](#appendix-the-full-catalogue).

---

### 1. Configuration and first-party knobs

**The idea:** change how the stock toolchain behaves. No new software and no cache to get wrong.

**Do these first.** They're boring, they stack with everything else in this post, and for most projects they're worth more than any third-party tool.

#### Debuginfo

On most projects, debuginfo is the single biggest knob. Generating DWARF costs codegen time, and moving it around dominates link time. Switching to `line-tables-only` typically gives 10–25% on clean builds and up to 25% on incremental rebuilds. cargo-wizard's author reports 30–40% faster incremental rebuilds from turning it off entirely.

```toml
[profile.dev]
debug = "line-tables-only" # backtraces still have file:line, but the debugger can't see variables

[profile.dev.package."*"]
debug = false # no debuginfo for dependencies at all
```

The catch is that it fails silently. Your debugger still stops at breakpoints and then shows you no variables. Make sure your team knows you changed it, or someone will lose an afternoon.

`split-debuginfo = "unpacked"` (the macOS default since 1.53) skips `dsymutil` and cuts linker work. On macOS in 2021 it took Cargo's own incremental build from 69s to 11s. On Linux with a fast linker, the gain is usually noise.

#### Linker

Since **Rust 1.90**, `x86_64-unknown-linux-gnu` uses the bundled `rust-lld` by default. The Rust blog measured a 7x faster link and a 40% faster end-to-end incremental build on ripgrep. If you're on that target with a rustup toolchain, you already have it. Distro-packaged rustc doesn't. See [category 3](#3-faster-linkers) for going further.

#### Codegen units and build overrides

- **`codegen-units`:** more units means more parallel LLVM work but slower code. The default (16, or 256 for incremental builds) is usually right for dev. Going much past your core count mostly adds overhead.
- **`[profile.dev.build-override] opt-level = 3`:** compiles build scripts, proc-macros and their dependencies with optimisations. It helps when proc-macro _execution_ dominates: a synthetic serde-heavy workload saw ~21%, but a real async-stripe build saw ~2%. It's a net loss on small projects, because `syn` and friends get compiled twice. Measure before you adopt it.

#### Nightly-only compiler flags

- **Parallel frontend** (`-Zthreads=N`, being renamed `--jobs-frontend`). It's been on by default on nightly since `nightly-2026-11-14`, with 2 threads. The rustc-perf numbers look great for a single crate built from scratch (`cargo check` 22% faster at 2 threads, 44% at 8). Whole-workspace gains are much smaller, around 15% at 8 threads, because Cargo already saturates your cores early in the build. It shines in the long serial tail, when one huge crate is building on its own. Too many threads cause contention, and there's a history of hangs and ICEs (internal compiler errors) with incremental. Nobody has reported miscompiles.
- **`-Zshare-generics`:** reuse monomorphisations from upstream crates instead of regenerating them. Already on by default for unoptimised builds. Sharing hides function bodies from LLVM, so optimised builds don't use it.
- **`-Zhint-mostly-unused`** / Cargo's `[hints] mostly-unused`: tells rustc to defer codegen of a crate's non-generic functions to the crates that actually call them. It's huge for crates with a big API surface where you only use a sliver. The call-for-testing post measured `windows` (all features) going from 3m48s to 2m55s, and `x11rb` halving. It hurts when misapplied, because functions used in several places get compiled in each, and the final crate becomes a serial bottleneck.
- **`resolver.feature-unification = "workspace"`:** unify features across the whole workspace, so building `-p foo` then `-p bar` doesn't recompile shared dependencies. A narrower, first-party version of cargo-hakari.
- **`-Zchecksum-freshness`:** use content hashes instead of mtimes to decide freshness. This is a correctness feature, not a speed one. No-op builds get slower (1.2x–2.45x on aws-sdk-rust), but CI cache restores and checkouts stop triggering spurious rebuilds.

#### Platform

On Windows, **Dev Drive** (ReFS plus a trusted flag that detaches antivirus filters) gives meaningful wins for any filesystem-heavy build. Microsoft cites up to 30% for C# builds, though nobody has published a Rust-specific benchmark. Excluding `target/` and `~/.cargo` from real-time antivirus scanning is the poor man's version.

#### Config generators

- **[cargo-wizard](https://github.com/kobzol/cargo-wizard)** (kobzol, 1.1k ★) writes these settings for you from templates. Honest and low-risk. On stable, it's mostly `debug = 0`.
- **Skip the "make Rust fast" wrappers** (fleet, rustm, fast-rust-dev, cargo-accelerate, cslim, ohmyrust). They write ten lines of `.cargo/config.toml`, and some do it destructively. fleet, the most popular at 2.4k ★, overwrites your config and exits 0 when the build fails.

#### Measure first

Measure before and after every change:

- **`cargo build --timings`** gives you an HTML timeline of every unit. It's the single most useful diagnostic.
- **[cargo-llvm-lines](https://github.com/dtolnay/cargo-llvm-lines)** finds monomorphisation bloat, which is where most "move the non-generic part into an inner function" wins come from. serde_json's compile time went from 40s to 28s after acting on its output.
- **`-Zmacro-stats`** shows how much code each proc-macro expands to, and **`-Ztime-passes`** shows which compiler phases take the time.

---

### 2. Shrinking the dependency graph

**The idea:** compile less code.

- **[cargo-machete](https://github.com/bnjbvr/cargo-machete)** (1.4k ★): finds unused dependencies with text search. Fast but imprecise, so you'll need an ignore list.
- **[cargo-shear](https://github.com/Boshen/cargo-shear)** (587 ★): same goal, but parses your source with rust-analyzer's parser. Fewer false positives, and it also finds misplaced dev-dependencies.
- **[cargo-udeps](https://github.com/est31/cargo-udeps)** (2.2k ★): actually compiles your project to see which dependencies get used. The most accurate, but needs nightly.
- **[cargo-unused-features](https://github.com/TimonPost/cargo-unused-features)** and **[cargo-features-manager](https://github.com/ToBinio/cargo-features-manager)**: turn off dependency features you don't use, and check the result still compiles.
- **[cargo-hakari](https://github.com/guppy-rs/guppy/tree/main/tools/cargo-hakari)**: generates a "workspace-hack" crate that forces one unified feature set across the workspace, so shared dependencies compile once.

The first four are pure hygiene. They can't produce a wrong build and they help in every scenario. Run cargo-shear or cargo-machete in CI.

cargo-hakari needs a warning. On Oxide's Omicron it gave up to a 1.7x cumulative improvement across a series of commands, and up to 100x on individual commands by eliminating redundant rebuilds. But it makes **cold builds bigger and slower**, because every package now gets the union of everyone's features. One small CLI's clean release build went from 126s to 436s and pulled in five times as many crates. It's for large workspaces where people build different subsets all day, not small projects. Once Cargo's `feature-unification = "workspace"` stabilises, that'll be a lighter alternative.

---

### 3. Faster linkers

**The idea:** replace the link step with a faster, more parallel linker. There's no cache, so there are no cache bugs. Every link still does all the work, just faster.

The link step is the floor of your edit loop. Every incremental rebuild of a binary ends with a full link of everything, and for large binaries with lots of debuginfo, linking can be most of the rebuild.

- **rust-lld**: the default on x86_64 Linux since 1.90. Already a big win over GNU ld, and the baseline everything else is compared to.
- **[mold](https://github.com/rui314/mold)** (17.8k ★, Linux): mature and massively parallel, and version 3.0 is a full Rust rewrite. It reports being 4.9x faster than lld on large C++ links. On a typical Rust project already using lld, expect 1–2x on the link itself and a few percent end-to-end. Memory-hungry: 20–37 GiB on the largest links.
- **[Wild](https://github.com/wild-linker/wild)** (4.2k ★, Linux, Wasm in progress): a from-scratch parallel linker in Rust, designed with incremental linking in mind. Pre-1.0 and moving fast. Its benchmarks show it beating mold on rust-analyzer (119ms vs 261ms), while mold's benchmarks show mold winning on huge debug links. Both are sensitive to configuration. No incremental mode in releases yet.
- **Apple ld-prime** (macOS): the default since Xcode 15 and already fast. It's why zld and the macOS fork of mold (sold) were archived.
- **[Bald](https://github.com/kevinheavey/bald)** (65 ★, Linux, macOS, Windows, Wasm): a drop-in parallel linker _plus an incremental relink cache_ that patches the previous output. Reports a 1.56x geomean speedup over mold 3.0. It's around a million lines of AI-written Rust from a single author, has been public for two months, and its main branch is often broken.
- **Experimental:** [reld](https://github.com/forge-ci/reld), [qld](https://github.com/KarpelesLab/qld), [oxld](https://github.com/SARDONYX-sard/oxld), [peregrine](https://github.com/elcoosp/peregrine), [Peony](https://github.com/coleleavitt/peony), [blinker](https://github.com/blasrodri/blinker) and [hyprlnk](https://github.com/iglpm/hyprlnk). All days to months old with 0–25 ★. Several (Peony, blinker, peregrine) are incremental designs with a resident daemon.

**How risky is it?** Linkers fail loudly. A bad link usually crashes or doesn't run at all, rather than producing subtly wrong code. The real risks are semantic: mold and lld differ from GNU ld in how they pick archive members and in linker script support. If you link kernels or embedded firmware with `SECTIONS` scripts, stay on GNU ld or lld.

**What to pick:** on Linux, try Wild or mold. It's one config change and trivially reversible:

```toml
# .cargo/config.toml
[target.x86_64-unknown-linux-gnu]
linker = "clang"
rustflags = ["-C", "link-arg=--ld-path=wild"] # or =mold
```

On macOS you're already on ld-prime. On Windows, switching from `link.exe` to `rust-lld` is the main lever.

The interesting frontier is **incremental linking**: patching the previous binary instead of relinking from scratch. Bald ships it, Wild is designing it, and rustd and Subsecond do their own version of it (see categories [13](#13-new-compilers-and-compiler-daemons) and [14](#14-hot-reloading-and-dynamic-linking)). I think this is where the next big edit-loop win comes from, because it attacks the one cost every other tool leaves behind.

---

### 4. Alternative codegen backends

**The idea:** keep rustc's frontend (parsing, type checking, borrow checking, monomorphisation) but replace LLVM with something faster. Backends are loaded with `-Zcodegen-backend`, so this is nightly-only or needs `RUSTC_BOOTSTRAP` tricks.

The ceiling depends on how much of your build is LLVM. For debug builds that's often 30–60% of rustc's time. The frontend and the link stay exactly the same.

#### [rustc_codegen_cranelift](https://github.com/rust-lang/rustc_codegen_cranelift)

The official alternative backend (2.2k ★), maintained by bjorn3 and shipped as a rustup component (`rustc-codegen-cranelift-preview`). It lowers MIR straight to Cranelift IR.

```toml
# Cargo.toml (nightly only)
cargo-features = ["codegen-backend"]

[profile.dev]
codegen-backend = "cranelift"
```

- **Gains:** the 2026 project goal measured incremental Zed builds 5–12% faster than LLVM end-to-end, and single-crate compilation 10–15% faster on average (up to 30%). The win is all in codegen.
- **Trade-offs:** the generated code is roughly LLVM `-O1` at best, with no inliner. No LTO, no coverage, and unwinding is off by default, so `Drop` doesn't run during a panic and `catch_unwind` doesn't work. SIMD intrinsics are incomplete. There are real miscompile bugs too: volatile loads and stores can be merged or deleted when optimising, which breaks MMIO.
- **Use it for:** dev builds on nightly, when you don't rely on `catch_unwind` and don't mind slower debug code. A common setup is Cranelift for your own crates and LLVM for dependencies, using per-package profile overrides.

#### [rustc_codegen_gcc](https://github.com/rust-lang/rustc_codegen_gcc)

**Not a speed tool.** I'm including it because people assume it is. It exists to target platforms LLVM doesn't support. Its codegen is serialised (libgccjit isn't thread-safe), so it's structurally slower than LLVM.

#### [TPDE](https://github.com/tpde2/tpde)

A research backend framework from TU Munich (689 ★). It takes LLVM IR and does instruction selection, register allocation and encoding in a single pass, skipping LLVM's Machine IR entirely. It reports 10–20x faster codegen than LLVM `-O0` on SPEC with similar code quality, but since it's backend-only, end-to-end C/C++ builds only get ~17% faster. No debug info yet. It's interesting because rustc could adopt it without a whole new MIR lowering.

#### [Forge](https://github.com/0xtlt/forge) and [flint](https://github.com/Ataraxy-Labs/flint)

Both appeared in the last month, and they share a codebase (flint carries "Copyright The Forge Authors" notices). Each combines:

1. **A new codegen backend** with its own SSA IR, optimiser (inlining, GVN, LICM, a loop vectoriser), register allocator and machine-code encoders for AArch64 and x86-64. It writes Mach-O and ELF directly, and does its own whole-program "LTO" using sidecar IR files stored next to each rlib.
2. **A content-addressed per-crate cache**, installed as `RUSTC_WRAPPER`, with copy-on-write restores and workspace path remapping (see [category 5](#5-compiler-caches-rustc_wrapper)).

They're aimed at **release builds**, not the debug loop. flint's headline is cold `--release` builds of 102 popular repos: 8906s down to 3804s in aggregate (2.34x). Of the 90 that both toolchains could build, 82 got more than 5% faster. ruff went from 375s to 74s and uv from 453s to 97s. Forge reports codegen around 5x faster than LLVM, with release builds costing about the same as an LLVM debug build.

**This is where you have to think hardest about soundness.** A cache bug gives you a stale build. A backend bug gives you a binary that compiles, links and is _silently wrong_.

Forge shipped miscompiles in its first week: `_addcarry_u64` lowered to `abort` (breaking num-bigint), `#[used]` statics silently dropped, and `#[ctor]` constructors not running. flint's own pre-release audit found segfaults, a `checked_add` returning `Some(0)`, and stack slot corruption in 100% safe Rust. All were fixed before the public release, but the regression suite is around eight programs plus a templated fuzzer. Both fall back to LLVM per crate when _compilation_ fails, which does nothing about wrong code.

Runtime performance is roughly at parity with LLVM on Forge's own geomean (about 1.07x slower) and worse in external reports. Debug info is line tables only. Like every backend, both are pinned to specific nightlies, with prebuilt plugins for only two or three host targets.

**Verdict:** impressive engineering and genuinely large release-build wins. If you build release artifacts over and over in CI and can tolerate the risk, try them with `--llvm` as your escape hatch and run your test suite against the output. I wouldn't ship binaries from them yet without serious differential testing.

[nanorust](https://github.com/nanocodexyz/nanorust) (three days old) and [crabbit](https://github.com/montaglue/crabbit) (an MLIR-style research backend) belong to the same family but aren't usable yet.

---

### 5. Compiler caches (`RUSTC_WRAPPER`)

**The idea:** Cargo calls the wrapper instead of rustc for every unit. The wrapper hashes everything that could affect the output. On a hit it restores the stored outputs, and on a miss it runs rustc and stores them. Cargo stays fully in charge of resolution, features and scheduling.

This is the biggest category and the one where 2026 changed the most. The designs have converged on a recognisable "modern" shape:

- **The key** is the compiler identity, the normalised arguments, the env vars rustc actually read (from dep-info's `# env-dep:` lines), content hashes of every source file rustc read, and content hashes of every `--extern` artifact.
- **Two-phase lookup.** You don't know which files rustc will read until it runs, so the tool records the inputs from the previous compile and uses them as a prediction for the next lookup.
- **Path normalisation.** Workspace, target, `CARGO_HOME` and sysroot paths are replaced with placeholders, so worktrees share keys.
- **Copy-on-write restores.** `clonefile` on APFS and `FICLONE` on btrfs/XFS mean restores cost no disk space and almost no time. This is what makes worktree workflows practical.
- **Failing closed.** Anything the tool can't model (unknown flags, response files, `-C target-cpu=native`) bypasses the cache and just runs rustc.

#### The main options

- **[sccache](https://github.com/mozilla/sccache)** (8.1k ★, since 2016): the incumbent. A daemon with lots of storage backends (S3, GCS, Redis, GitHub Actions, WebDAV) and distributed compilation via sccache-dist. It doesn't cache bin, dylib, proc-macro or incremental crates, and misses are slower than plain rustc. Version 0.20 (Nov 2026) added `SCCACHE_BASEDIRS` for hits across checkouts.
- **[kache](https://github.com/kunobi-ninja/kache)** (1.9k ★, Feb 2026): uses reflink restores, caches executables and build-script runs, has a daemon with a scheduler, and shims C/C++/CUDA compilers. Remote storage on S3. Very correctness-focused: it has bumped its cache key version 35 times, each one forcing a full cold rebuild. The authors report a 10.75x faster warm Firefox build.
- **[mr-boxington](https://github.com/jdx/mr-boxington)** (mbx, 914 ★, Aug 2026): from the author of mise. Caches **workspace crates and build-script runs**, shares rustc incremental state across CI runners, owns `target/` with disk budgets, and has a machine-wide CPU/memory scheduler. Remote storage on S3 or [mbx-cache](https://github.com/jdx/mr-boxington-cache). It replaces `cargo` on your PATH and is disk-hungry (3 GB vs rust-cache's 1.3 GB).
- **[cargo-rail](https://github.com/loadingalias/cargo-rail)** (233 ★, Nov 2025): a custom rustc driver that _observes_ every file read (including proc-macro reads), every linker lookup and every library search, with around 197 distinct reasons to bypass the cache. Arguably the most rigorous key in the category. It publishes no benchmarks on principle, has no remote storage, and installs globally.
- **[zccache](https://github.com/forge-ci/zccache) / [soldr](https://github.com/forge-ci/soldr)** (30 / 18 ★): a daemon with an in-memory metadata cache and a file watcher. Claims ~1ms hits vs sccache's ~170ms, but the daemon becomes a bottleneck under high parallelism.
- **[stow](https://github.com/water-rs/stow)** (1 ★): a signed _public_ cache of prebuilt crates plus a local cache. The only tool here with a real supply-chain trust model. Nobody's using it yet.

**Smaller variations on the same design** (0–29 ★, mostly single-author and weeks old): [tinymold](https://github.com/tinyhumansai/tinymold), [naspeed](https://github.com/dacsang97/naspeed), [trucker](https://github.com/alfredjeanlab/trucker), [DamasMus](https://github.com/excsn/damasmus), [cargo-reapi](https://github.com/TamedTornado/cargo-reapi), [forklift](https://github.com/paritytech/forklift), [vcache](https://github.com/Unto-Labs/vcache), [nanocompile](https://github.com/justrach/nanocompile), [sccache-wrapper](https://github.com/moriyoshi/sccache-wrapper) and [smeltr](https://github.com/specta-rs/smeltr).

**Hosted options:** [depot cargo](https://depot.dev/changelog/2025-06-30-depot-cargo-command), [Namespace](https://namespace.so/docs/integrations/sccache), [Tuist](https://tuist.dev/blog/2026/11/13/rust-support) and [BoringCache](https://boringcache.com/rust-build-cache). These are mostly sccache (or, for Tuist, a custom wrapper) pointed at the vendor's storage. depot cargo is literally sccache behind a WebDAV endpoint, and Depot's own Zed benchmark shows a _slower_ warm build.

#### What a compiler cache can't do

It can't help your edit loop. You just changed the crate, so it misses. Everything downstream misses too, because the hash of its `--extern` input changed. That's the crate-granularity problem again.

In tinymold's own benchmarks, a one-line edit takes 0.53s without it and 0.55s with it. mbx's edit benchmarks are flat or slightly slower. Caches win on **cold builds, new worktrees, branch switches and CI**, not on the edit loop.

#### How risky is it?

The key question is: _what inputs can't it see?_

- sccache, kache and mbx can't see proc-macro file and env reads, because they're not in dep-info. cargo-rail and Tuist's recorded-read mode can.
- Tools that cache build scripts (mbx, kache, corgi, Tuist) trust the `rerun-if-*` declarations.
- If `-C target-cpu=native` is keyed as the literal string `"native"`, a shared remote cache will happily serve code built for a different CPU. mbx does this on the Rust side.
- Hardlink restores (mbx's fallback) make outputs read-only, which breaks plain `cargo` afterwards.

#### What to pick

- **CI, mixed C/C++/Rust, distributed compilation, maximum maturity:** sccache.
- **Lots of worktrees on one machine, and you want workspace crates and build scripts cached too:** mbx or kache. mbx is more invasive (it owns `target/` and shims `cargo`) but caches more. kache is less invasive and has a longer correctness track record.
- **Paranoid about correctness:** cargo-rail. Measure it yourself, since it publishes no numbers.

---

### 6. Worktree and target-dir sharing

**The idea:** instead of caching individual compilations, give a new worktree a warm `target/` by cloning, sharing or leasing an existing one. Then fix up Cargo's freshness metadata so Cargo trusts the clone.

This is the "agents and worktrees" category, and nearly all of it is from the last few months. It works because Cargo's target dirs are mostly relocatable: Cargo doesn't hash absolute paths into unit hashes, and registry and git dependencies never appear in dep-info. The only things that need repairing are the mtimes of workspace files and, sometimes, absolute paths baked into incremental state and debuginfo.

- **[ferry](https://github.com/patwrall/ferry):** builds a warm "base" per commit inside a user and mount namespace, where the checkout is always mounted at the same path. It then copy-on-write clones that base into each new worktree, and only stamps mtimes after byte-comparing each file. The paths are genuinely identical, so incremental state works too. Linux only, and needs unprivileged user namespaces. Reports the first edit after spawning a worktree as 6–10x faster than a cold one (ripgrep 1.1s vs 7.1s, rust-analyzer 7.7s vs 74s).
- **[cargo-warm](https://github.com/amxv/cargo-warm) and [cargo-seed](https://github.com/samoylenkodmitry/cargo-seed):** clone a sibling worktree's target dir, check files against git blobs, and rebase the mtimes. cargo-seed runs automatically from a `post-checkout` hook. On ext4 the "clone" is a full copy of a 10–50 GB directory.
- **Target-dir pools:** [cargo-pool](https://github.com/louisponet/cargo-pool), [cargo-slot](https://github.com/ntedvs/cargo-slot), [Oxide](https://github.com/inflatable-cookie/oxide), [epicenter](https://github.com/TheAnalist/epicenter), [Warm](https://github.com/theblixguy/warm-worktrees) and [cargo-worktree-budget](https://github.com/goldenmonkeyrnd/cargo-worktree-budget). These lease target dirs to worktrees, often behind a symlink so the path stays stable.
- **mtime fixers:** [cargo-hold](https://github.com/Ellipsis-Labs/cargo-hold) and [timelord](https://github.com/bearcove/timelord) (fasterthanlime) just record a content hash → mtime map and restore matching mtimes after a checkout. Pair them with any CI cache that restores `target/`.
- **[huacnlee/cargo](https://github.com/huacnlee/cargo)** (308 ★): a _fork of Cargo_ that moves build output to `$CARGO_HOME/targets/<repo-hash>`, shared by every worktree and clone of a repo, with a machine-wide dependency cache and LRU garbage collection. The author reports five worktrees of a 525-crate workspace building in 1.6 minutes and 5.1 GB, instead of 8.5 minutes and 33.6 GB. Edits are 0.5–1s slower.

**How risky is it?** Cargo stays in charge, so failures mostly turn into rebuilds rather than wrong builds. The exception is mtime forgery: if a tool marks a changed file as fresh, Cargo skips the rebuild. The careful tools (ferry, cargo-seed, cargo-warm) byte-compare before stamping. The risk is in the details, and these are all weeks-old, single-author projects reading Cargo's private formats.

**What to pick:** if you run lots of agents in worktrees on Linux with btrfs or XFS, ferry is the most rigorous option. Otherwise, a path-normalising compiler cache like mbx or kache gets you most of the benefit with less magic, and is easier to remove. And keep an eye on the next category, because Cargo is building this itself.

---

### 7. Cargo's own build cache (nightly)

**The idea:** do what categories 5 and 6 do, but inside Cargo itself, so you don't need a wrapper, a fork or mtime tricks.

Most of the tools above exist because Cargo has never shared build output between checkouts. The Cargo team knows, and they've spent the last year and a half laying the groundwork to fix it properly. If you've heard that "Cargo has a content-addressed cache on nightly now", that's half true, and it's worth knowing which half.

#### The groundwork (stable)

- **Cargo 1.91 added [`build-dir`](https://doc.rust-lang.org/cargo/reference/build-cache.html).** It splits `target/` in two: `target/` keeps what you actually want (binaries, docs, timing reports), and `build-dir` holds the intermediates (rlibs, rmetas, build script output, incremental state). It's opt-in, since both still default to `target/`.
- **Cargo 1.100 gave every build unit its own directory.** Instead of everything being piled into `deps/` and `.fingerprint/`, each unit now lives in `build/<package>/<unit-hash>/`. That sounds like housekeeping, but it's the whole prerequisite: you can't skip building something, lock it or garbage collect it until you can point at one directory and say "that's this unit". It got there the hard way. It was stabilised in July, then [rolled back](https://github.com/rust-lang/cargo/pull/17187) because the extra `-L` paths blew past OS command-line limits on big projects, and stabilised again in 1.100.

#### What's on nightly: a shared object store

On 7 December, [cargo#17512](https://github.com/rust-lang/cargo/pull/17512) landed a **shared content-addressed store**, behind [`-Zshared-object-storage`](https://doc.rust-lang.org/nightly/cargo/reference/unstable.html#shared-object-storage). Stable Cargo ignores the setting, so it's safe to turn on globally in `~/.cargo/config.toml`:

```toml
[unstable]
shared-object-storage = true
```

After each unit compiles, Cargo hashes every output file with blake3 and stores it in `~/.cargo/storage/v1/objects/`. Each file is reflinked into the store where the filesystem supports it, and hardlinked where it doesn't. A small JSON manifest records which blobs belong to which unit. Build the same dependency in a second project and the bytes are only stored once. The docs suggest turning on `profile.trim-paths` as well, because removing absolute paths makes more artifacts byte-identical, which means more deduplication.

#### What it doesn't do yet

**This is deduplication, not caching.** Cargo doesn't check the store before it builds. It just avoids storing the same bytes twice. In a quick test with the feature on, deleting `target/` and rebuilding recompiled `itoa` from scratch, exactly as before. The actual cache ("this unit is already built, put it in place and move on") is designed and being built on top of the store, tracked in [cargo#17453](https://github.com/rust-lang/cargo/issues/17453) and the long-running [cargo#5931](https://github.com/rust-lang/cargo/issues/5931), which has been open since 2018.

So today it gets you **disk, not time**. The PR author measured 20–50% less disk and 1–3% build overhead from the hashing. That's a real win if you're the person with five agent worktrees and a full SSD (hi). It does nothing if you wanted CI to stop recompiling `serde`.

Some sharp edges to know about before turning it on:

- **`cargo clean` doesn't clean the shared store yet**, so `rm -rf target` frees nothing and it'll look broken. Use `cargo +nightly clean gc --max-shared-storage-age <duration>`.
- **It lives in `~/.cargo`**, and there's an open discussion about moving it to `~/.cache`.
- **Build scripts and proc-macros are unresolved.** A build script that rewrites its own `OUT_DIR` can corrupt a hardlinked blob that other projects share. The first version of the cache will exclude proc-macros, and probably anything downstream of a build script. Since `syn` has a build script, that's a big slice of a typical dependency graph.
- **The companion `-Zfine-grain-locking`**, which lets several Cargo processes build in the same `build-dir` without one global lock, has an [open deadlock bug](https://github.com/rust-lang/cargo/issues/17508) when two builds compile the same units.

#### How fast could it be?

The only numbers for a _working_ cache come from a pre-merge prototype in [cargo#5931](https://github.com/rust-lang/cargo/issues/5931), with aggressive rules that cached every non-local crate. Across ~20 open-source projects, building everything went from 12m59s to 3m27s with a warm cache. Five Alacritty worktrees went from 2m53s and 5.8 GB to 42s and 3.5 GB. Treat those as "what's possible", not "what's coming in the next release". epage has been clear that the first version will be conservative, and the 2026 goal says stabilisation probably won't happen within the goal period.

#### How it compares to the third-party caches

sccache, kache and mbx sit in front of rustc as a `RUSTC_WRAPPER` and have to work out the cache key from the command line and dep-info. Cargo's argument, made in its [goal document](https://goals.rust-lang.org/2026/cargo-cross-workspace-cache.html), is that it already knows the dependency graph, the unified features and each unit's fingerprint, so it can key more accurately without an extra process in the loop. The store design overlaps a lot with kache (blake3, content addressing, reflink or hardlink restores). The difference is that Cargo's version will eventually be the default, needs no setup, and doesn't fight anything else for the one `RUSTC_WRAPPER` slot.

**What to pick:** if disk space is your problem, turn it on today, add `trim-paths`, and remember to GC. If build time is your problem, it doesn't help yet, so keep using a third-party cache. Once the cache itself lands, I expect it to make most of categories 5 and 6 unnecessary for local development. Remote caching for CI is a separate, later step.

#### The rest of the Cargo team's work

The cache is the headline, but it's not the only build-performance work going on in Cargo:

- **[Build analysis](https://goals.rust-lang.org/2025h2/cargo-build-analysis.html)** (`-Zbuild-analysis`): records timings and rebuild reasons across runs, so `cargo report` can tell you _why_ something rebuilt.
- **[Checksum freshness](https://github.com/rust-lang/cargo/issues/14136)** (`-Zchecksum-freshness`): content hashes instead of mtimes. The shared store needs this anyway, since mtimes are exactly what breaks when files are shared between workspaces.
- **[Global cache GC](https://github.com/rust-lang/cargo/issues/12633)**: automatic cleanup of old downloads and registry sources has been on by default since 1.88. GC for target directories is still missing.
- **`hint-mostly-unused`** (`-Zprofile-hint-mostly-unused` in Cargo): see [category 1](#1-configuration-and-first-party-knobs). For the rustc-side work (Relink Don't Rebuild, the parallel frontend, Cranelift and TPDE), see [category 12](#12-compiler-changes-in-rustc-itself).

---

### 8. Cargo replacements with content-addressed stores

**The idea:** use Cargo only for dependency resolution (or not at all), then plan and run every rustc invocation yourself against a machine-wide content-addressed store. This gives the tool full control over keys, paths, scheduling and what gets cached, at the price of reimplementing Cargo's semantics.

- **[corgi](https://github.com/ConradIrwin/corgi)** (70 ★, by Conrad Irwin of Zed): uses `cargo --unit-graph`, then runs rustc and build scripts itself, with SHA-256 action keys and verified manifests of what each step read. Machine-wide cache and a careful key design. No benchmarks yet and one reported Android regression. LTO is silently disabled, so it's not for release builds.
- **[mitts](https://github.com/alex09x/mitts)** (7 ★): a full Cargo-replacing build executor with ~1,500 tests and a harness that checks parity with Cargo. The author reports building 12 worktrees at once in 13 minutes vs 76 with Cargo.
- **[Cinder](https://github.com/CapSoftware/cinder)** (101 ★, by Cap): leaves Cargo in charge but checks whether a command can be skipped entirely, and patches Mach-O binaries in place. 11–17x faster no-op builds. macOS only, and relies on undocumented Cargo internals that have already broken once.
- **[justrust](https://github.com/1jehuang/justrust)** (36 ★): a Cargo front end with a portable dependency cache, a daemon that speculatively prebuilds, and **hosted remote compilation** on forked Cargo and rustc. Its headline 3.41x compares a hosted 24-core server against a laptop, so take it with a grain of salt.
- **Experimental** (0–5 ★): [Igel](https://github.com/iglpm/igel), [Artificer](https://github.com/manaforged/artificer), [kiln](https://github.com/heicfast/kiln), [Tong](https://github.com/swarnimarun/tong), [rmake](https://github.com/M5Devs/rmake), [jato](https://github.com/benmyles/jato) (observes syscalls), [Oak Oil](https://github.com/oakoliver/oak-oil), [fRust](https://github.com/Seggys116/frust) and [QuickRust](https://github.com/machinefabric/quickrust). Some of these (kiln, and Igel's install path) don't currently work.

**How risky is it?** In theory these can be _more_ sound than wrappers, since everything is content-hashed and there are no mtime games. In practice, every reimplementation of Cargo drifts: cfg evaluation, feature resolution, `links` handling, rpath, `MACOSX_DEPLOYMENT_TARGET` defaults, LTO. A replacement that disagrees with Cargo builds something slightly different from what `cargo build` would, and you might not notice.

**What to pick:** these are research-grade. corgi is the one to watch. Keep `cargo` as the build your CI trusts.

---

### 9. CI caching

**The idea:** save and restore directories, Docker layers or compiler caches between CI runs.

- **[Swatinem/rust-cache](https://github.com/Swatinem/rust-cache)** (2k ★): the default for GitHub Actions. Caches `~/.cargo` and the dependency part of `target/`, keyed on the lockfile, toolchain and environment. It deliberately only caches third-party dependencies, so your own crates always recompile. Subject to GitHub's 10 GB per-repo limit and eviction.
- **[sccache-action](https://github.com/Mozilla-Actions/sccache-action):** sccache using the GitHub Actions cache as its backend. Per-crate granularity, but chatty (one request per crate) and subject to GitHub's rate limits. With matrix builds running concurrently, a large fraction of writes can be silently dropped.
- **[cargo-chef](https://github.com/LukeMathWalker/cargo-chef)** (2.8k ★, 5.7M downloads): the standard for Rust in Docker. It builds a "recipe" from your manifests and lockfile, compiles dependencies in one layer and your code in the next. Since all dependencies share one layer, any lockfile change rebuilds all of them. Slower on a cold cache.
- **[supergreen / cargo-green](https://github.com/fenollp/supergreen):** turns each rustc call into a BuildKit build with a generated Dockerfile, so BuildKit's content-addressed store caches each crate and can export to a registry. Clever and hermetic, but needs Docker/BuildKit and is Linux-only.
- **Older Docker approaches:** [cargo-build-deps](https://github.com/nacardin/cargo-build-deps) and [cargo-wharf](https://github.com/denzp/cargo-wharf) (abandoned).
- **Directory snapshots and hosted caches:** [Leafwing cargo-cache](https://github.com/Leafwing-Studios/cargo-cache), [raviqqe/cargo-cache](https://github.com/raviqqe/cargo-cache), [BoringCache](https://boringcache.com/rust-build-cache), [WarpBuild](https://warpbuild.com/) and [Clipper](https://github.com/clipper-registry/cache/tree/main/rust).
- **[hurry](https://github.com/attunehq/hurry):** a remote cache keyed on Cargo's unit hash. **Dead.** The company pivoted, and it can't run on Rust 1.93+ because Cargo removed `--build-plan`. A cautionary tale about depending on Cargo's internals.

**What to pick:** on GitHub Actions, rust-cache is the low-effort baseline. Once your workspace crates dominate build time, add sccache with a real S3 bucket (not the GitHub Actions backend), or mbx if you also want build scripts and incremental state cached. For Docker, use cargo-chef. Pair any `target/` restore with cargo-hold so mtimes don't defeat it.

---

### 10. Hermetic build systems

**The idea:** stop using Cargo as the build system. Describe every crate as a target in a language-agnostic build graph, invoke rustc directly in a sandbox with declared inputs, and cache every action by content hash, both locally and remotely.

This is how Google, Meta and other large companies build Rust. It gets you **remote caching and remote execution that actually work**, polyglot builds, and correctness by construction: an undeclared dependency simply fails to compile. The price is leaving the Cargo ecosystem's ergonomics behind.

#### Build systems

- **[Bazel](https://github.com/bazelbuild/rules_rust) + rules_rust:** mature but pre-1.0 (0.75). It has rmeta pipelining, and `crate_universe` generates targets for crates.io dependencies. There's no incremental compilation within a crate, so small edits to big crates can be slower than Cargo. No `cargo check` equivalent, and rust-analyzer needs extra setup. Known cache-key bug: transitive sources read by `format_args!` inside a dependency's macros aren't declared as inputs.
- **[Buck2](https://github.com/meta/buck2) + [Reindeer](https://github.com/facebookincubator/reindeer):** what Meta uses for its Rust monorepo. A daemon with an incremental computation graph (DICE), 0.1s no-op builds and REAPI remote execution. Reindeer converts `Cargo.lock` into Buck targets, but every crate with a `build.rs` needs a hand-written fixup. The local edit loop is often worse than Cargo's, and there are no stable releases.
- **[moon](https://github.com/moonrepo/moon):** a task runner that caches whole `cargo` _tasks_ by input hash and only runs affected projects. Coarse, but cheap to adopt.
- **Niche:** [Please](https://github.com/thought-machine/please) with [rust-rules](https://github.com/becomeliminal/rust-rules), [justbuild](https://github.com/just-buildsystem/rules-rust) and [Pants](https://github.com/pantsbuild/pants) (which doesn't actually compile Rust).

**REAPI servers** for remote caching and execution with Bazel, Buck2 and Pants: [NativeLink](https://github.com/TraceMachina/nativelink) (written in Rust, source-available FSL licence), [BuildBuddy](https://github.com/buildbuddy-io/buildbuddy), [Buildbarn](https://github.com/buildbarn/bb-deployments), [buildfarm](https://github.com/buildfarm/buildfarm), [bazel-remote](https://github.com/buchgr/bazel-remote) and [EngFlow](https://www.engflow.com) (commercial). Several of the newer Cargo-world caches (tinymold, cargo-rbe, cargo-reapi, objfs) speak REAPI too.

#### Nix

Nix sits somewhere in between: hermetic like Bazel, but usually still running Cargo inside each derivation.

- **[crane](https://github.com/ipetkov/crane)** (1.5k ★): the most popular. Two derivations, one for all dependencies and one for your code, reusing Cargo's own target dir. Simple, but any lockfile change rebuilds every dependency. [naersk](https://github.com/nix-community/naersk), [nix-cargo-integration](https://github.com/yusdacra/nix-cargo-integration) and [flakebox](https://github.com/rustshop/flakebox) use the same two-layer idea.
- **[crate2nix](https://github.com/nix-community/crate2nix)**, [cargo2nix](https://github.com/cargo2nix/cargo2nix) and [bloomery](https://github.com/actionable-work/bloomery): one derivation per crate, which gives real per-crate sharing through the binary cache across projects. Cold builds are slower (`codegen-units = 1` for determinism, and no pipelining), and every toolchain bump rebuilds the world.
- **[bob](https://github.com/numtide/bob)** (numtide): replays per-crate Nix derivations _outside_ the sandbox, with rustc incremental compilation and rmeta pipelining, for a fast dev loop. Experimental and not hermetic.
- **Infrastructure:** [Attic](https://github.com/zhaofengli/attic) (binary cache) and [tribuchet](https://github.com/Mic92/tribuchet) (remote builders).

**What to pick:** Bazel or Buck2 only if you already have, or want, a polyglot monorepo and a team to own the build. Nix with crane if you're already on Nix for reproducibility. These are organisational decisions, not something to adopt just because you want faster Rust builds.

---

### 11. Remote and distributed execution

**The idea:** run the build somewhere with more cores. There are three quite different designs.

#### 1. Offload the whole command

Sync the source to a big machine, run `cargo` there with a persistent `target/`, then sync the artifacts back. Simple and correct, because Cargo is still in charge. It can't share work between developers, though, and you pay the sync latency on every build.

- **[rch](https://github.com/Dicklesworthstone/remote_compilation_helper)** (72 ★): the agent-era version. A Claude Code or Codex hook intercepts build commands and dispatches them to a scored pool of SSH workers. It's aimed at the CPU contention you get from many local agents. The per-invocation overhead is significant for small builds.
- **[offshore](https://github.com/traumventures/offshore)** (autoscaled cloud VMs with warm slots) and **[acola](https://github.com/soylent-io/acola)** (uses FUSE to expose your live source tree on the remote, so there's no sync step).
- **Others:** [cargo-remote](https://github.com/sgeisler/cargo-remote) (the original, now abandoned), [crunch](https://github.com/Vikk-17/crunch), [cargo-plane](https://github.com/robinvandernoord/cargo-plane), [rcargo](https://github.com/igun997/rcargo), [Farhand](https://github.com/Rayrsn/farhand), [cargo-tesseract](https://github.com/tristanpoland/Cargo-Tesseract), [OxideSwarm](https://github.com/DuongNAD/OxideSwarm) and [rbs](https://github.com/RhizoNymph/rust-build-server).

#### 2. Distribute each crate

A `RUSTC_WRAPPER` ships each rustc invocation to a pool of workers.

- **sccache-dist** is the mature option, used for Firefox.
- **Others:** [crabfarm](https://github.com/rennerdo30/crabfarm) (peer-to-peer), [rustc-dist](https://github.com/estokes/rustc-dist), [cargo-distbuild](https://github.com/rinsane/cargo-distbuild), [cargo-rbe](https://github.com/ivucica/cargo-rbe) (REAPI client) and [rargo](https://github.com/Clavigers/rargo2).

This is limited by Rust's critical path. Crates need each other's metadata, so you can't fan out a long dependency chain, and shipping rlibs back and forth eats bandwidth.

#### 3. REAPI remote execution

Via Bazel or Buck2 (see [category 10](#10-hermetic-build-systems)). The most effective option, but it means adopting a hermetic build system.

**What to pick:** for most teams, a beefy remote dev box (or an offshore/acola-style setup) beats all the distributed approaches. Reach for sccache-dist if you're at Firefox scale.

---

### 12. Compiler changes in rustc itself

**The idea:** make rustc itself faster or smarter. This is the long-term fix, and in 2026 the Rust Project has an unusually ambitious set of build-performance goals. Most aren't usable today, but they'll decide which third-party tools become obsolete.

#### Upstream work

- **Parallel frontend:** on by default on nightly (2 threads) since November 2026. See [category 1](#1-configuration-and-first-party-knobs).
- **[Relink, Don't Rebuild](https://goals.rust-lang.org/2026/relink-dont-rebuild.html)** (2026 goal, accepted MCP, draft PRs): hash each crate's _public API_ (everything reachable from its rmeta). If a change doesn't alter that hash, dependents skip recompiling and just relink. Zed's internal prototype took `check` from 8s to 1.2s and `build` from 20s to 2.8s. This goes straight at the "a private edit rebuilds the world" problem. There are two risks: if the hash misses something, you get a silent miscompile; and because the hash is sensitive to spans, adding a `dbg!` may still trigger rebuilds.
- **[Polymorphization](https://goals.rust-lang.org/2026/polymorphization.html)** (2026 goal, draft PR, unfunded): merge monomorphised instances that only differ in types with identical layouts. Estimated speedups of 30%–2x on post-monomorphisation work. Currently unsound around `TypeId`.
- **[Incremental Systems Rethought](https://goals.rust-lang.org/2026/incremental-system-rethought.html)** (2026 goal, RFC closed): stop throwing away the whole incremental cache when command-line flags change, so switching between `check` and `build` doesn't start from scratch.
- **`-Zcache-proc-macros`** (nightly): caches derive expansions in incremental state. 10–32% faster on serde-heavy no-op re-checks. Unsound by design, since there's no purity check.
- **`-Zhint-mostly-unused`** (nightly): see [category 1](#1-configuration-and-first-party-knobs).
- **Cargo's build cache:** see [category 7](#7-cargos-own-build-cache-nightly).

#### Out-of-tree compiler patches

- **[headstart](https://github.com/PowderworksCode/headstart)** (198 ★): emits an "early rmeta" once item signatures are checked but _before_ function bodies are type-checked, so dependents can start sooner. A deeper version of Cargo's pipelining. Reports up to 54% faster `cargo check` on rust-analyzer, with a median around 20%. You have to build a patched rustc and Cargo yourself, and there's one known incremental bug.
- **[ohm](https://github.com/astral-sh/ohm)** (Astral): a complete forked toolchain (rustc, Cargo, clippy, rustfmt) built with PGO and BOLT. It turns on the public-API hash (Relink, Don't Rebuild), `-Zthreads=8`, cached relinks and cross-worktree sharing by default, and reports 2.36x faster end-to-end over replayed dev sessions. The README says plainly that it **may be unsound** and should never be used for CI, releases or final test results. I appreciate the candour: it's the honest version of what several other tools are implicitly doing.
- **[cargo-slicer](https://github.com/yijunyu/cargo-slicer):** a custom rustc driver that replaces MIR bodies it _thinks_ are unreachable with `Unreachable`. If it guesses wrong, the build still succeeds and the binary crashes at runtime. Research, with questionable benchmarks.
- **Others:** [rust-compile-speed-patches](https://github.com/OmarAfet/rust-compile-speed-patches), [cacher](https://github.com/cordx56/cacher) (memoises borrow-check results) and [krabby](https://bal-e.org/speed/krabby/) (a from-scratch frontend designed for item-level parallelism, which currently parses with `syn` and nothing more).

---

### 13. New compilers and compiler daemons

**The idea:** throw away crate-at-a-time batch compilation. Keep a warm process holding the whole program's semantic state, compile and cache at **function granularity**, and patch or JIT-execute the result.

This is the most radical category, and where the most dramatic edit-loop numbers come from. It's also where soundness is weakest, because these tools reimplement large parts of the language.

#### [blaze](https://github.com/indexable-inc/blaze) (Indexable, YC F26, 3.2k ★)

A from-scratch Rust compiler and build driver with its own frontend, trait solver, borrow checker, non-LLVM backend (AArch64 is mature, x86-64 is lagging), linker, and a fork of `std` pinned to one nightly. No Cargo and no rustc.

- **How it works:** the unit of reuse is a function, type, impl, macro call or test, not a crate. Each result is keyed by its normalised tokens plus a "read list" of every query it observed, _including negative observations_ like "this impl doesn't exist". Results live in an append-only content-addressed store shared by every worktree on the machine, and keys ignore paths and formatting. `run` and `test` go through a lazy JIT that only compiles functions that are actually reached, using witness tables for generics to avoid eager monomorphisation.
- **Claimed speed:** 19–83x faster single-function rebuilds than Cargo (helix 6.84s → 82ms, bevy 22.8s → 884ms). But those are **v1 numbers**, and v1 was a different architecture that wrapped Cargo and used rust-analyzer plus Cranelift. There's no public scoreboard for the current v2. Cold builds are at parity with Cargo, not faster.
- **Soundness:** the most principled design in this post, with a formal invariant and runtime checks for missing keys. The issue tracker is unusually candid about cache-key bugs that have already happened (compiler identity missing from proc-macro keys, LTO inputs missing). More worrying for an agent loop: there are open bugs where `blaze test` reports a pass with exit 0 after a `compile_error!`, `--jit` exits 0 without type checking, and there's no `--features` flag, so cfg-gated code is never compiled.
- **Trade-offs:** pinned to one nightly. AArch64 only in releases (installing on x86-64 Linux fails). The default `build` output is a JIT launcher, not a normal binary. Memory-heavy.
- **Verdict:** a serious, well-funded bet on vertical integration. Interesting as a fast pre-check alongside Cargo on Apple Silicon. Just don't let it be the only thing gating a merge.

#### [rustd](https://github.com/DioxusLabs/rustd) (Dioxus Labs, 255 ★)

A compiler daemon built on **rust-analyzer's** semantic database (salsa). It adds the missing last step: lowering rust-analyzer's monomorphised MIR to Cranelift (or LLVM), one function at a time.

- **How it works:** on the first build, Cargo and rustc build dependencies, build scripts and proc-macros as normal, and rustd records the link line. After that, rustd compiles only your workspace crates, function by function, into an object that's linked _ahead_ of rustc's rlibs (the first definition wins). On an edit, it either relinks a small patch object or **splices**: it appends new code to the already-linked executable and overwrites each changed function's entry point with a jump. Functions live in a content-addressed store that can be shared across worktrees and machines via S3.
- **Claimed speed:** after a one-line edit on real projects, ripgrep goes from 1.28s to 0.36s, fd from 0.52s to 0.17s and hyperfine from 0.36s to 0.15s. The 10x+ numbers come from a synthetic 200-crate workspace designed to stress crate granularity. Cold builds are slower, and on macOS with Cranelift, ripgrep was slower than Cargo.
- **Soundness:** rigorous differential testing (2,686 of 2,690 rustc run-pass UI tests match, and 20 of the 21 problems its fuzzer found are fixed). But there are two structural issues: rust-analyzer isn't a sound frontend, and **there's no borrow checker**, so rustd will happily build and run programs rustc rejects, like a use-after-move.
- **Trade-offs:** pinned to exactly Rust 1.99.0, since it has to match rustc's unstable ABI, layout, mangling and `TypeId`. It "never falls back", so one unsupported function anywhere fails the build. Uses up to 9.4 GB of memory on dioxus-cli. Last commit was October 2026.
- **Verdict:** a great demonstration that function-level codegen works, and the clearest explanation of the ABI-coupling problem I've read. Not something to depend on.

#### [Relax](https://github.com/makepad/relax) (Makepad, 722 ★)

A whole-toolchain **JIT**: lexing, macro expansion, trait solving, borrow checking (lazily, in the background), optimisation and machine code generation, all in-process. `relax run` executes a Cargo package without producing a binary. Functions compile on first call and get re-optimised as they get hot.

It reports a large game going from clean checkout to first frame in 11s vs around 3 minutes with Cargo, with 0.2–3.6s hot patches. It explicitly doesn't keep Rust's safety guarantees, since borrow checking may finish _after_ the code has run, and it never produces artifacts. It's a live-coding environment, not a build tool.

#### Others

- **[cargo-refresh](https://github.com/berezovyy/cargo-refresh):** a persistent rust-analyzer + Cranelift compiler that patches a running process by appending code and jumping to it.
- **[hyprc](https://github.com/iglpm/hyprc):** a from-scratch debug compiler with no borrow checking. Can't print to stdout yet.
- **[vixen](https://vixen.rs/):** a content-addressed, sandboxed build system. No proc-macros or build scripts.
- **[rust-rtpc](https://github.com/LoopyLuci/rust-rtpc):** scaffolding.
- **[cargoless](https://github.com/IggyGG/cargoless):** a warm rust-analyzer daemon for agent loops.

**The common thread:** every one of these gets its speed by **not doing something rustc does**, or by doing it lazily. That might be borrow checking, full monomorphisation, crate-level invalidation or producing a standalone binary. That's the right trade-off for an inner loop and the wrong one for anything you have to trust. Run them _alongside_ `cargo check`, never instead of it.

---

### 14. Hot reloading and dynamic linking

**The idea:** don't rebuild the program, patch the running one. Or split the program into dynamic libraries so a rebuild only relinks a small piece.

#### Hot-patching

- **[Subsecond](https://github.com/DioxusLabs/dioxus/tree/main/packages/subsecond) + ThinLink** (Dioxus, via `dx serve`): on an edit, `dx` replays the exact rustc invocation for just the crate you changed, then "thin-links" only the changed object against a cached archive of everything else, producing a patch dylib. The running process `dlopen`s it and atomically swaps a jump-table pointer. It never rewrites live code or suspends threads, which is a real improvement over Detours-style patching. Patches land in under 500ms. It relies on brittle toolchain internals (deleting Cargo fingerprint files, replaying raw rustc arguments, parsing symbol tables). Changing a struct's layout or adding a global needs a restart.
- **[cargo-hot](https://github.com/hecrj/cargo-hot)** (by hecrj of iced) and **[gpui-hot-reload](https://github.com/Graham-04/gpui-hot-reload)** package Subsecond for other frameworks. [ipbp](https://github.com/jkelleyrtp/ipbp) was the research prototype, now archived.
- **[hot-lib-reloader](https://github.com/rksm/hot-lib-reloader-rs)** (763 ★): the classic approach. Move the code you're iterating on into a `dylib` crate and reload it when it changes. It doesn't make compilation any faster (the crate is still compiled and linked), but you don't lose state by restarting. Changing a function signature segfaults.
- **Variations:** [hotcode](https://github.com/alordash/hotcode), [chaud](https://github.com/TimNN/chaud), [dexterous_developer](https://github.com/lee-orr/dexterous_developer) (archived; migrated Bevy ECS state across reloads), [reloady](https://github.com/anirudhb/reloady), [libhotpatch](https://github.com/Dasaav-dsv/libhotpatch) and [reknot](https://github.com/exveria1015/reknot).

#### Dynamic linking for faster links

- **[Bevy's `dynamic_linking`](https://bevy.org/learn/quick-start/getting-started/setup/):** compiles the whole engine into one dylib, so your game only links against it. Bevy's docs call it "the most impactful compilation time decrease", with measured 2x incremental gains. With mold the win can disappear or even reverse, and it adds startup time from 300k+ exported symbols.
- **[cargo-add-dynamic](https://github.com/rksm/cargo-add-dynamic) and [cargo-dylib](https://github.com/TheAlgorythm/cargo-dylib):** generic "make this dependency a dylib" wrappers.
- **`-C prefer-dynamic`:** link std dynamically.
- **[rubicon](https://github.com/bearcove/rubicon)** (fasterthanlime): makes it _possible_ to split a program into independent cdylib modules with deduplicated globals. Link times dropped from 12–20s to under a second per module. Self-described as "cursed".
- **[venus](https://github.com/ml-rust/venus):** notebook cells compiled as cdylibs against a prebuilt "universe" rlib, optionally with Cranelift.

**What to pick:** if you're building a GUI or a game, Subsecond (via `dx` or cargo-hot) is the biggest edit-loop win available on stable Rust today. For everything else, a fast linker gets you most of what dynamic linking used to.

---

### 15. Everything else

- **Precompiled proc-macros with [watt](https://github.com/dtolnay/watt)** (dtolnay): proc-macros compiled to WebAssembly and run by an interpreter embedded in the macro crate, so users never compile `syn`. It's sandboxed and deterministic by construction, which is great for caching. But expansion is roughly 100x slower (one `#[derive(Deserialize)]` took 9ms native vs 1.4s interpreted), and the last release was in 2023. The idea lives on in proposals for rustc-native Wasm proc-macros, which would also fix the "proc-macros are untracked" problem from earlier.
- **Resource governance:** [wolfrs](https://github.com/Ahaduzzamankhan/wolfrs), [cargo-shepherd](https://github.com/aeiouofficial/rust_cargo_shepherd), [rust-linker-concurrency](https://github.com/jschwe/rust-linker-concurrency) and mbx's built-in scheduler stop concurrent Cargo processes from OOMing your machine. With a lot of agents running, this really matters: mbx measured six overlapping jobs going from 67s (with 172 concurrent compilers) to 55s with its scheduler. [cargo-sidestep](https://github.com/ScriptedAlchemy/cargo-sidestep) routes around Cargo's file locks.
- **A faster feedback loop:** [bacon](https://github.com/Canop/bacon) (3.5k ★) runs `cargo check` on save. It doesn't make anything faster, but you see errors sooner.
- **Process-level caching:** [Firebuild](https://github.com/firebuild/firebuild) intercepts libc with `LD_PRELOAD` and can cache _any_ process, including all of `cargo build`. It reports librsvg clean rebuilds going from 38s to 2.8s. It's source-available with paid commercial licences, and needs SIP disabled on macOS. [jato](https://github.com/benmyles/jato) does something similar with seccomp.

---

## Choosing a tool

Start at the top and stop when you're fast enough.

**Everyone, today, on stable:**

1. `debug = "line-tables-only"`, and `debug = false` for dependencies.
2. On Linux, Wild or mold (on top of the default rust-lld). On Windows, rust-lld and a Dev Drive.
3. Run `cargo build --timings`, then cargo-shear or cargo-machete, and check cargo-llvm-lines on your heaviest crates.
4. On GitHub Actions, Swatinem/rust-cache. In Docker, cargo-chef.

**If you're on nightly:**

5. Cranelift for dev builds (keep LLVM for dependencies if runtime speed matters).
6. The parallel frontend, `-Zhint-mostly-unused` for giant API crates, and workspace feature unification.
7. If disk is your problem, turn on Cargo's `-Zshared-object-storage` (with `trim-paths`). It won't make builds faster yet, but it's where all of this is heading.

**If your problem is lots of checkouts or agents:**

8. A path-normalising compiler cache with copy-on-write restores: mbx (most complete) or kache (less invasive). On Linux with btrfs or XFS, look at ferry.

**If your problem is CI:**

9. sccache with a real S3 bucket, or mbx with mbx-cache, so workspace crates and build scripts get cached too.
10. If you're a large polyglot monorepo with a build team, Bazel or Buck2 with remote execution.

**If your problem is the GUI or game edit loop:**

11. Subsecond (`dx serve`) or cargo-hot, and Bevy's `dynamic_linking`.

**If you like living on the edge:**

12. Forge or flint for release-build codegen (and run your tests on the output). blaze, rustd or Relax as a fast pre-check _alongside_ `cargo check`, never instead of it. ohm, if you're OK with its own "may be unsound" warning.

### How bad is it when the tool is wrong?

From least to most painful:

- **Spurious rebuild** (annoying): Nix, Bazel, Buck2, checksum-freshness, and mtime fixers when they err on the cautious side.
- **Link error or crash at startup** (obvious): linkers, dylib splitting, share-generics.
- **Stale artifact from an incomplete cache key** (subtle, you end up testing old code): all compiler caches, Cargo replacements, worktree sharing, Cargo's shared store (hardlink corruption), `-Zcache-proc-macros`, Relink Don't Rebuild.
- **Compiler accepts invalid code** (subtle, CI must still run rustc): rustd, Relax (lazy borrow checking), hyprc, blaze (open bugs).
- **Silent miscompile** (worst, wrong behaviour in production): codegen backends (Cranelift, Forge, flint, TPDE), cargo-slicer, polymorphization.

---

## Closing thoughts

After looking at 226 of these, a few patterns stand out.

**The architecture has converged.** A dozen projects independently arrived at the same design: a content-addressed store per unit, input sets derived from dep-info, path placeholders, reflink restores, and a bypass for anything they can't model. sccache's 2016 design is the common ancestor. The 2026 generation mostly differs in _what_ it's willing to cache (build scripts? workspace crates? incremental state?) and how it handles paths. Cargo's own shared object store is heading to the same place, and once it can actually restore units, much of categories 5, 6 and 8 becomes redundant.

**The big wins need something finer than a crate.** Every tool that keeps rustc's crate-at-a-time model hits a floor: editing a crate recompiles it and re-checks everything downstream. The tools with 10x+ edit-loop numbers (blaze, rustd, Relax, Subsecond, ohm's public-API hash) all break crate granularity somehow. The upstream version of this is Relink, Don't Rebuild, and I think it's the most important item on the Rust Project's list.

**Trust is the real constraint, not speed.** It's now pretty easy to build something 10x faster than Cargo for one specific scenario by skipping work. The hard part is knowing when skipping is safe. The best projects here (cargo-rail, blaze, ohm, rustd and Forge's docs) are explicit about where their soundness ends and fail loudly when they hit it. Be wary of any tool whose README lists speedups but not failure modes.

**Most of these won't exist in a year.** More than half of the tools here are under six months old, have fewer than ten stars and a single author, and were largely written by agents. That's not a criticism: some are excellent, and the exploration is valuable. But it does mean you should favour tools that are easy to _remove_, like config changes, linkers and `RUSTC_WRAPPER` caches. Be careful with anything that replaces `cargo` on your PATH, moves your `target/` directory, or becomes the thing your CI trusts.

---

## Appendix: the full catalogue

Every item I found, grouped by category. Stars are from the GitHub API on 2026-12-08. Items without stars are docs, flags, issues or hosted services.

### 1. Configuration and first-party knobs (35)

- [rustc parallel frontend](https://github.com/rust-lang/rust/issues/113349): rustc's parallel front-end (parsing, name resolution, type/borrow checking across threads), now default on nightly and worth up to ~44% on single-crate checks.
- [Cargo build analysis](https://github.com/rust-lang/cargo/issues/15844): Unstable Cargo feature that records build sessions and adds `cargo report sessions/timings/rebuilds` for diagnosing unnecessary rebuilds.
- [fleet](https://github.com/suptejas/fleet) (2.4k ★): Rust build tool that wraps cargo with sccache, lld and RAM disks, claiming up to 5x faster compiles.
- [cargo-wizard](https://github.com/kobzol/cargo-wizard) (1.1k ★): Applies Cargo profile/config templates tuned for fast compile times (or runtime speed / binary size).
- [cargo-llvm-lines](https://github.com/dtolnay/cargo-llvm-lines) (533 ★): Counts LLVM IR lines per generic function so you can find and shrink the monomorphisation bloat driving long codegen times.
- [ohmyrust](https://github.com/agnogad/ohmyrust) (269 ★): Agent-oriented Rust CLI toolkit bundling build caching and fast-iteration setup so coding agents do not repeatedly rebuild or bloat target/.
- [cargo-accelerate](https://github.com/khulnasoft/cargo-accelerate) (3 ★): Zero-config CLI that diagnoses a Rust project's compile time and applies optimisations to its Cargo config and Cargo.toml.
- [rustm](https://github.com/mew-sh/rustm) (3 ★): Cargo wrapper that automatically stacks Cranelift for dev codegen, mold/lld for linking, LLVM for release, and PGO/BOLT.
- [fast-rust-dev](https://github.com/cs50victor/fast-rust-dev) (3 ★): Interactive CLI that inspects the machine and Cargo project and walks through build-speed/target-size changes one at a time with approval.
- [cargo-chronoscope](https://github.com/ymw0407/cargo-chronoscope) (2 ★): Records Cargo's machine-readable build events into SQLite, diffs builds and posts a sticky per-branch build-time comment on PRs.
- [cargo-mux](https://github.com/broomstick-ai/cargo-mux) (0 ★): Lets many git worktrees share one Rust build cache when several coding agents build the same project concurrently.
- [hyprcross](https://github.com/iglpm/hyprcross) (0 ★): Cross-compiles and cross-tests Rust natively on the host with target SDKs/sysroots and hyprlnk, avoiding Docker/VM overhead.
- [tamp.sccache](https://github.com/tamp-build/tamp-sccache) (0 ★): RUSTC_WRAPPER around sccache adding S3/Azure/GCS/Redis/GitHub-Actions-cache backends for shared Rust compile caching.
- [cargoscope](https://github.com/techdevfun/cargoscope) (0 ★): Parses cargo build --timings output, ranks the cheapest build-time fixes and detects build scripts that rerun every time.
- [cargo-build-trace](https://github.com/darkraider01/Cargo-build-trace) (0 ★): Prototype that reconstructs the build critical path from cargo -Zbuild-analysis logs to find what to optimise.
- [-Zshare-generics](https://doc.rust-lang.org/nightly/unstable-book/compiler-flags/share-generics.html): Nightly flag letting a crate share generic instantiations with downstream crates instead of re-monomorphising them; on by default at opt-level 0.
- [cargo build-std](https://doc.rust-lang.org/cargo/reference/unstable.html#build-std): Unstable Cargo feature that rebuilds std/core/alloc from source with your flags/profile, enabling optimised std for dev builds and avoiding prebuilt-std mismatches.
- [hint-mostly-unused](https://blog.rust-lang.org/inside-rust/2025/07/15/call-for-testing-hint-mostly-unused/): Nightly rustc attribute/flag telling the compiler an item is rarely used, deferring codegen of a crate's API items until downstream actually uses them.
- [-Zchecksum-freshness](https://doc.rust-lang.org/cargo/reference/unstable.html#checksum-freshness): Nightly Cargo flag deciding staleness by hashing file contents instead of mtimes, which makes restored target caches actually reusable.
- [Workspace feature unification](https://doc.rust-lang.org/cargo/guide/build-performance.html): `[resolver] feature-unification = "workspace"` keeps the same dependency features active regardless of which package you build, eliminating incidental rebuilds.
- [debug = "line-tables-only"](https://doc.rust-lang.org/cargo/guide/build-performance.html): Cargo profile setting trimming debuginfo for workspace members and disabling it for dependencies, speeding codegen, linking and disk use.
- [split-debuginfo](https://doc.rust-lang.org/cargo/reference/profiles.html#split-debuginfo): Cargo profile setting ("unpacked"/"packed") that moves DWARF out of the final link, sharply cutting debug-build link time.
- [embed-bitcode = false](https://doc.rust-lang.org/rustc/codegen-options/index.html#embed-bitcode): Stops embedding LLVM bitcode in rlibs when LTO is not used, reducing codegen work and target directory size.
- [codegen-units](https://doc.rust-lang.org/cargo/reference/profiles.html#codegen-units): Splitting a crate into more codegen units lets LLVM parallelise codegen, trading some runtime optimisation for faster builds.
- [Cargo `build-override` profile with `opt-level = 3`](https://doc.rust-lang.org/cargo/reference/profiles.html#build-dependencies): Compiles build scripts and proc macros optimised so they execute faster during the build, paying off in macro-heavy projects.
- [-C prefer-dynamic](https://doc.rust-lang.org/rustc/codegen-options/index.html#prefer-dynamic): Links libstd dynamically instead of statically, reducing link time and link work on rebuilds.
- [cargo -Zavoid-dev-deps](https://doc.rust-lang.org/nightly/cargo/reference/unstable.html#avoid-dev-deps): Nightly Cargo flag that skips resolving/building dev-dependencies for plain `cargo build`, shrinking the build graph.
- [-Zgitoxide](https://doc.rust-lang.org/nightly/cargo/reference/unstable.html#gitoxide): Nightly Cargo flag using the gitoxide implementation for Git operations, speeding dependency fetches for git-sourced crates.
- [Cargo sparse registry protocol](https://blog.rust-lang.org/inside-rust/2023/01/30/cargo-sparse-protocol/): Sparse HTTP index protocol (default since Cargo 1.70) that removes the full crates.io git-index clone from dependency resolution.
- [cargo build --timings](https://doc.rust-lang.org/cargo/reference/timings.html): Built-in per-crate, per-phase timing report (HTML) for finding the real bottleneck before you optimise a build.
- [-Zmacro-stats](https://doc.rust-lang.org/unstable-book/compiler-flags/macro-stats.html): Nightly rustc flag measuring how much code each macro expands to, exposing proc-macro/derive bloat that slows compilation.
- [-Ztime-passes](https://doc.rust-lang.org/unstable-book/compiler-flags/time-passes.html): Nightly rustc flag printing per-pass timings, including run_linker, so you can see whether codegen or linking dominates.
- [-Zbinary-dep-depinfo](https://doc.rust-lang.org/unstable-book/compiler-flags/binary-dep-depinfo.html): Unstable rustc flag fingerprinting binary dependencies so unrelated changes don't force full rebuilds.
- [-Zmir-opt-level=0](https://doc.rust-lang.org/unstable-book/compiler-flags/mir-opt-level.html): Disables MIR optimisation passes for debug builds, cutting frontend work when runtime performance does not matter.
- [Windows Dev Drive](https://learn.microsoft.com/en-us/windows/dev-drive/): ReFS-based Windows volume with Defender performance mode; Microsoft reports roughly 20-30% faster Rust builds when target/ and CARGO_HOME live on one.

### 2. Shrinking the dependency graph (6)

- [cargo-udeps](https://github.com/est31/cargo-udeps) (2.2k ★): Uses nightly rustc to find unused dependencies that can then be deleted from the build graph.
- [cargo-machete](https://github.com/bnjbvr/cargo-machete) (1.4k ★): Finds unused dependencies so they can be removed from Cargo.toml, shrinking build work.
- [cargo-shear](https://github.com/Boshen/cargo-shear) (587 ★): Detects and removes unused or misplaced dependencies so Cargo stops building crates and features the project does not need.
- [cargo-hakari](https://github.com/guppy-rs/guppy/tree/main/tools/cargo-hakari): Generates workspace-hack crates that unify dependency features/versions across a workspace, eliminating duplicate dependency builds and feature-divergence rebuilds.
- [cargo-unused-features](https://github.com/TimonPost/cargo-unused-features) (299 ★): Finds enabled-but-unused feature flags and prunes them, shrinking dependency code that must be compiled.
- [cargo-features-manager](https://github.com/ToBinio/cargo-features-manager) (114 ★): TUI/CLI that enables, disables and prunes dependency features so Cargo compiles a smaller dependency graph.

### 3. Faster linkers (15)

- [mold](https://github.com/rui314/mold) (17.8k ★): Very fast drop-in Unix linker (3.0 rewritten in Rust) that dramatically cuts Rust link times versus GNU ld and typically lld.
- [Wild](https://github.com/wild-linker/wild) (4.2k ★): Very fast ELF and WebAssembly linker written in Rust, designed around incremental linking and to outperform mold/lld.
- [zld](https://github.com/michaeleisel/zld) (1.2k ★, archived): Faster drop-in replacement for Apple's ld64 Mach-O linker, commonly wired into Cargo configs to cut macOS link times.
- [sold](https://github.com/bluewhalesystems/sold) (526 ★, archived): Fast linker for ELF and Mach-O aimed at cutting link time in large C++/Rust builds and providing fast linking off-Linux.
- [Bald](https://github.com/kevinheavey/bald) (65 ★): Single drop-in linker for ELF, Mach-O, PE/COFF and Wasm with incremental linking, claiming to beat mold/ld/LLD/Wild.
- [reld](https://github.com/forge-ci/reld) (25 ★): Fork of Wild turned into a "polylinker" that adds Windows COFF and macOS Mach-O via lld bridges, with incremental linking at the core of its architecture.
- [uld](https://github.com/fzakaria/uld) (21 ★): Minimal from-scratch linker written in Rust, an experimental new entrant in the fast-linker space alongside mold and Wild.
- [qld](https://github.com/KarpelesLab/qld) (1 ★): Fast parallel link editor in pure Rust, argv-compatible with GNU ld, gold, lld and mold (ELF/PE/Mach-O, LTO).
- [Peony](https://github.com/coleleavitt/peony) (1 ★): Incremental ELF linker with a resident daemon that relinks one-file changes in single-digit milliseconds and drops into rustc as the linker.
- [peregrine](https://github.com/elcoosp/peregrine) (1 ★): Deterministic Mach-O linker for Apple arm64 with parallel passes, a resident daemon and clone-and-patch relinks of changed tiles.
- [hyprlnk](https://github.com/iglpm/hyprlnk) (0 ★): Fast cross-platform linker that works as a drop-in for link.exe, lld-link, Apple ld and GNU ld/mold, usable standalone by rustc.
- [oxld](https://github.com/SARDONYX-sard/oxld) (0 ★): Early link.exe-compatible PE/COFF linker written in Rust, including PDB generation and LLVM LTO support.
- [blinker](https://github.com/blasrodri/blinker) (0 ★): Resident incremental Mach-O linker for Rust on Apple Silicon that makes cargo's link step ~3.7x faster.
- [rust-lld as the default linker on x86_64-unknown-linux-gnu](https://blog.rust-lang.org/2025/09/01/rust-lld-on-1.90.0-stable): Rust 1.90 made bundled rust-lld the default linker on x86_64-unknown-linux-gnu, cutting link times with no extra setup.
- [Apple ld-prime](https://developer.apple.com/documentation/xcode-release-notes/xcode-15-release-notes): Apple's new Mach-O linker, shipped in Xcode 15 and substantially faster than the old ld64 for linking Rust binaries on macOS.

### 4. Alternative codegen backends (8)

- [rustc_codegen_cranelift](https://github.com/rust-lang/rustc_codegen_cranelift) (2.2k ★): Cranelift-based rustc backend (nightly component) that compiles debug builds much faster than LLVM at some runtime cost.
- [rustc_codegen_gcc](https://github.com/rust-lang/rustc_codegen_gcc) (1.2k ★): libgccjit AOT codegen backend for rustc, offering an alternative to LLVM for compile-time and target tradeoffs.
- [TPDE / TPDE-LLVM](https://github.com/tpde2/tpde) (689 ★): Fast baseline compiler back-end framework being prototyped as a rustc codegen option (an accepted Rust project goal) to beat LLVM compile speed.
- [Forge](https://github.com/0xtlt/forge) (351 ★): Rust-only codegen backend intended as an LLVM replacement, starting with aarch64-apple-darwin, to cut codegen time.
- [flint](https://github.com/Ataraxy-Labs/flint) (16 ★): Runs normal cargo commands with an LLVM-free codegen backend plus a machine-wide build store shared by every checkout.
- [tachyon](https://github.com/hkmatsumoto/tachyon) (16 ★): Experimental Rust compiler backend focused specifically on compilation speed rather than generated-code quality.
- [nanorust](https://github.com/nanocodexyz/nanorust) (5 ★): Experimental rustc MIR-to-machine-code backend with its own content-addressed Cargo driver, aiming at deterministic fast builds.
- [crabbit](https://github.com/montaglue/crabbit) (1 ★): LLVM-free rustc codegen backend in pure Rust (MIR to aarch64/NVPTX) aimed at fast debug compilation.

### 5. Compiler caches and cache servers (28)

- [sccache](https://github.com/mozilla/sccache) (8.1k ★): RUSTC_WRAPPER compiler cache reusing rustc/C/C++ outputs locally or from S3/GCS/Redis/Azure, including an sccache-dist distributed mode.
- [kache](https://github.com/kunobi-ninja/kache) (1.9k ★): Zero-copy, content-addressed compiler cache for Rust/C/C++/CUDA that restores artifacts via reflinks across worktrees and CI, with S3/GCS/shared-FS/OCI remotes.
- [mr-boxington](https://github.com/jdx/mr-boxington) (914 ★): Build cache that reuses Cargo compiler outputs across worktrees and CI while keeping target directories within a disk budget.
- [cargo-rail](https://github.com/loadingalias/cargo-rail) (233 ★): Rust monorepo engine that plans only affected work, restores verified compiler results and drives caching/release workflows.
- [cachepot](https://github.com/paritytech/cachepot) (174 ★, archived): Parity's sccache fork with extra fixes/hardening and cloud-backed remote caching for Rust builds.
- [hurry](https://github.com/attunehq/hurry) (55 ★): YC-backed commercial drop-in `hurry cargo build` that reads Cargo's build plan and restores missing artifacts from a managed remote cache.
- [Rust Elastic Build](https://github.com/RSI-Labs/Rust-Elastic-Build) (39 ★): Build system for AI-agent Rust workflows: incremental cache like sccache/Bazel plus active GC of orphaned dependency artifacts.
- [zccache](https://github.com/forge-ci/zccache) (30 ★): Drop-in sccache/ccache replacement daemon with a compile journal and artifact store for fast Rust/C/C++ rebuilds.
- [cargo-reapi](https://github.com/TamedTornado/cargo-reapi) (29 ★): RUSTC_WRAPPER shared compile cache for cross-worktree reuse with in-flight miss coalescing, implemented against the Remote Execution API.
- [forklift](https://github.com/paritytech/forklift) (27 ★): Parity's rustc-wrapper cache that decides hits from rustc arguments and runs Cargo through its own caching server.
- [mbx-cache](https://github.com/jdx/mr-boxington-cache) (23 ★): Self-hostable remote build-cache server for mbx (and mise's task cache).
- [soldr](https://github.com/forge-ci/soldr) (18 ★): Makes installed Rust tools and build outputs appear instantly by pairing a tool cache (crgx) with the zccache compiler cache.
- [nanocompile](https://github.com/justrach/nanocompile) (7 ★): Small Zig binary acting as a local compiler cache for Rust, Zig and Xcode builds, with Cloudflare R2 experiments.
- [vcache](https://github.com/Unto-Labs/vcache) (6 ★): Compilation cache for C/C++/Rust that rewrites absolute paths so hits survive moving between worktrees, CI runners and machines.
- [objfs](https://github.com/nnunley/objfs) (6 ★): Distributed build cache and remote-execution client for Rust over the Remote Execution API v2, intercepting rustc through Cargo's wrapper.
- [trucker](https://github.com/alfredjeanlab/trucker) (3 ★): RUSTC_WRAPPER that clones already-compiled crates into each worktree or clone, backed by a garbage-collected bounded store.
- [tinymold](https://github.com/tinyhumansai/tinymold) (1 ★): Content-addressed compiler cache with a rustc-wrapper integration and a remote server speaking REAPI/Bazel/Turborepo cache protocols, built for agentic CI.
- [stow](https://github.com/water-rs/stow) (1 ★): Signed prebuilt-crate cache plus a local daemon/wrapper that drops cached dependencies straight into target/, and otherwise replaces sccache locally.
- [naspeed](https://github.com/dacsang97/naspeed) (1 ★): Transparent RUSTC_WRAPPER that stores each compiled crate once per volume and clones it copy-on-write into every target dir, with a machine-wide rustc slot pool.
- [sccache-wrapper](https://github.com/moriyoshi/sccache-wrapper) (1 ★): RUSTC_WRAPPER that normalises absolute paths in rustc invocations so sccache gets cache hits across different git worktrees.
- [distc](https://github.com/smriti-kumar/distributed-compiler-cache) (1 ★): Peer-to-peer distributed build cache for C, C++ and Rust storing compiled artifacts across local storage nodes.
- [smeltr](https://github.com/specta-rs/smeltr) (0 ★): Worktree-friendly Rust compiler cache so parallel checkouts and coding agents share compiled artifacts.
- [DamasMus](https://github.com/excsn/damasmus) (0 ★): Rust-native rustc cache and target-dir deduplicator that also caches proc-macros, build scripts and incremental compiles, with copy-on-write artifact clones.
- [cachette](https://github.com/mediavee/cachette) (0 ★): Single-binary remote build cache server for Gradle and sccache, usable as a shared Rust compile cache.
- [drc-rs](https://github.com/brmmm3/drc-rs) (0 ★): Distributed Rust compilation cache sharing compiled artifacts across machines to cut rebuild time.
- [Tuist Cargo cache](https://tuist.dev/blog/2026/11/13/rust-support): `tuist cargo build` caches eligible crate compilations, dependency builds and build-script runs locally and remotely, with build insights.
- [depot cargo](https://depot.dev/changelog/2025-06-30-depot-cargo-command): Drop-in replacement for cargo that wires sccache to Depot's remote cache; all the normal cargo subcommands still work.
- [Namespace remote cache](https://namespace.so/docs/integrations/sccache): Hosted remote cache with an sccache integration and short-lived credentials tailored for Rust CI runners.

### 6. Worktree and target-dir sharing (15)

- [timelord](https://github.com/bearcove/timelord) (40 ★): Preserves file mtimes across fresh CI checkouts by hashing contents and restoring unchanged timestamps, keeping Cargo incremental builds valid.
- [cargo-hold](https://github.com/Ellipsis-Labs/cargo-hold) (17 ★): Uses content-based change detection and monotonic timestamps so Cargo's incremental state survives CI cache restores.
- [Warm](https://github.com/theblixguy/warm-worktrees) (10 ★): Wraps Cargo (also SwiftPM/Xcode/tsc) and reuses build output across git worktrees via a managed build checkout and file cloning.
- [epicenter](https://github.com/TheAnalist/epicenter) (6 ★): Shared Cargo dependency vault with separate per-job build dirs, aimed at CI and parallel agents so dependencies compile once per machine.
- [ferry](https://github.com/patwrall/ferry) (5 ★): Gives each agent worktree a private fork of one warm Cargo build instead of a cold target directory.
- [cslim](https://github.com/aak1247/cslim) (5 ★): Cargo wrapper that manages target dirs, reclaims idle ones and shares compatible artifacts across projects through versioned sccache namespaces.
- [cargo-warm](https://github.com/amxv/cargo-warm) (2 ★): Safely forks Cargo build state so newly created git worktrees start with a warm build.
- [cargo-turbo](https://github.com/drmhse/cargo-turbo) (1 ★): Wrapper that restores cold/clean-checkout builds from previous recordings and gives rustc the cores the dependency graph leaves idle.
- [cargo-sidestep](https://github.com/ScriptedAlchemy/cargo-sidestep) (0 ★): Cargo wrapper that avoids target-directory lock contention by routing concurrent builds into isolated lanes.
- [cargo-spore](https://github.com/chirayuoli/cargo-spore) (0 ★): Compresses an idle Rust build cache 59-98% and restores a warm build in seconds.
- [cargo-pool](https://github.com/louisponet/cargo-pool) (0 ★): Shares warm cargo target directories between git worktrees so parallel worktrees don't each rebuild dependencies.
- [cargo-seed](https://github.com/samoylenkodmitry/cargo-seed) (0 ★): Starts new git worktrees with a cargo target copied from a seed and prunes unused output.
- [cargo-worktree-budget](https://github.com/goldenmonkeyrnd/cargo-worktree-budget) (0 ★): Keeps one warm Cargo build directory shared across Linux worktrees while keeping checkout-local binaries.
- [cargo-slot](https://github.com/ntedvs/cargo-slot) (0 ★): Lets parallel git worktrees share incremental Rust build artifacts (`cargo slot build`).
- [Oxide](https://github.com/inflatable-cookie/oxide) (0 ★): Cargo wrapper keeping build output in one shared, size-limited pool so new checkouts and worktrees reuse compiled dependencies.

### 7. Cargo's own build cache (2)

- [Cargo cross-workspace build cache](https://doc.rust-lang.org/cargo/reference/build-cache.html): Cargo's build-dir/build-cache work (a 2026 project goal) separating shareable build output from target/ so artifacts are reused across workspaces and worktrees.
- [-Zshared-object-storage](https://doc.rust-lang.org/nightly/cargo/reference/unstable.html#shared-object-storage): Nightly Cargo flag that deduplicates build artifacts across workspaces in a blake3 content-addressed store under `~/.cargo/storage`. Saves disk; doesn't skip builds yet.

### 8. Cargo replacements and forks (13)

- [huacnlee/cargo](https://github.com/huacnlee/cargo) (308 ★): Cargo fork where all worktrees and AI agents share one self-limiting build directory, avoiding clean rebuilds and unbounded target growth.
- [Cinder](https://github.com/CapSoftware/cinder) (101 ★): Cap's experimental Cargo-compatible dev accelerator with a warm compiler daemon; reuses validated build/check/test results and patches simple edits without a full rebuild.
- [corgi](https://github.com/ConradIrwin/corgi) (70 ★): Cargo-compatible, deterministic, sandboxed, content-addressed build tool with a machine-wide shared cache, feature unification and cached test runs.
- [justrust](https://github.com/1jehuang/justrust) (36 ★): Hosted/remote Rust compile service optimised for coding agents, claiming ~3.4x telemetry-weighted speedup over stock Cargo.
- [mitts](https://github.com/alex09x/mitts) (7 ★): Rust-first build system that plans the Cargo workspace itself, invokes rustc directly and stores dependency outputs in a machine-wide content-addressed cache.
- [QuickRust](https://github.com/machinefabric/quickrust) (5 ★): Drop-in cargo replacement enabling line-tables-only debuginfo, parallel frontend, Wild when installed, a global artifact cache and early cutoff.
- [fRust](https://github.com/Seggys116/frust) (1 ★): Thin accelerator over the existing toolchain: content-addressed unit store, central target dirs, queued build locks and a clean-build UI.
- [Oak Oil](https://github.com/oakoliver/oak-oil) (1 ★): Cargo-compatible executor that records Cargo's plan, restores unchanged units from a content-addressed store and produces byte-identical output.
- [Tong](https://github.com/swarnimarun/tong) (1 ★): Experimental hermetic, Cargo-compatible monorepo build system that lowers every build step into explicit cacheable actions.
- [Artificer](https://github.com/manaforged/artificer) (0 ★): Cargo shim that reuses compiled crates across every checkout, worktree and CI runner on a machine.
- [kiln](https://github.com/heicfast/kiln) (0 ★): Content-addressed Rust build system that drives your own rustc, stores compiled units in a shared artifact store, schedules on the critical path and keeps a resident daemon.
- [Igel](https://github.com/iglpm/igel) (0 ★): Cargo-compatible Rust build system/package manager persisting every compiled crate in a shared content-addressable store for worktrees, branches and CI agents.
- [vixen](https://vixen.rs/): Experimental demand-driven build system with a build language, VFS and sandbox, born from frustration with building Rust code (by Amos Wenger/bearcove).

### 9. CI caching (11)

- [cargo-chef](https://github.com/LukeMathWalker/cargo-chef) (2.8k ★): Computes a dependency-only Docker layer so container builds cache and skip recompiling dependencies.
- [rust-cache](https://github.com/Swatinem/rust-cache) (2k ★): GitHub Action implementing smart Cargo/rustc target, registry and git-dependency caching with rustc-version-aware keys for CI.
- [cargo-wharf](https://github.com/denzp/cargo-wharf) (239 ★): Builds Rust in Docker with each crate compiled in its own cached layer, so dependency rebuilds are avoided.
- [sccache-action](https://github.com/Mozilla-Actions/sccache-action) (211 ★): GitHub Action that installs and configures sccache plus its remote cache backend for Rust CI jobs.
- [cargo-build-deps](https://github.com/nacardin/cargo-build-deps) (76 ★): Cargo subcommand that builds only dependencies so Docker layers can cache them before your source changes.
- [Leafwing-Studios/cargo-cache](https://github.com/Leafwing-Studios/cargo-cache) (24 ★): Caches Cargo build files so repeat builds and CI jobs restore compiled artifacts instead of rebuilding.
- [supergreen / cargo-green](https://github.com/fenollp/supergreen) (23 ★): Cargo plugin and RUSTC_WRAPPER that forwards compiles to BuildKit builders and shares fine-grained cache entries via a Docker registry.
- [Clipper cache](https://github.com/clipper-registry/cache/tree/main/rust): GitHub Actions cache that mounts target/ as a volume and uses nightly -Zchecksum-freshness to make CI builds genuinely incremental.
- [cargo-cache (raviqqe/cargo-cache) GitHub Action](https://github.com/raviqqe/cargo-cache) (0 ★): GitHub Action that saves and restores Rust build caches in `target` and `~/.cargo`.
- [BoringCache](https://boringcache.com/rust-build-cache): Hosted Rust build cache for Cargo and worktrees that reuses completed build artifacts locally and in CI.
- [WarpBuild](https://warpbuild.com/): GitHub Actions runner service advertising ~2x faster builds with Rust incremental compilation and build caching across jobs.

### 10. Hermetic build systems (31)

- [Buck2](https://github.com/meta/buck2) (4.6k ★): Meta's fast hermetic multi-language build system with first-class Rust rules, a daemon, incremental graphs and REAPI remote execution.
- [moon](https://github.com/moonrepo/moon) (4.2k ★): Bazel-inspired polyglot monorepo build system with a Rust toolchain and content-hash task caching / affected-only execution.
- [Pants](https://github.com/pantsbuild/pants) (3.9k ★): Pants' experimental rust_package target brings Rust into its dependency graph with fine-grained invalidation, caching and remote execution.
- [Please](https://github.com/thought-machine/please) (2.6k ★): High-performance multi-language build system with hash-based caching and Rust support via its rust_rules.
- [Attic](https://github.com/zhaofengli/attic) (2.2k ★): Self-hostable Nix binary cache with global dedup, so Nix-built Rust derivations are fetched instead of rebuilt.
- [NativeLink](https://github.com/TraceMachina/nativelink) (1.7k ★): Open-source REAPI-compatible remote build cache and remote execution server used for Bazel/Buck2/Pants Rust builds.
- [crane](https://github.com/ipetkov/crane) (1.5k ★): Nix library for building Cargo projects with per-crate incremental artifact caching, so unchanged dependencies are never rebuilt.
- [naersk](https://github.com/nix-community/naersk) (1k ★): Nix function that builds Rust projects without configuration or code generation, making Cargo builds sandbox-friendly and cacheable in Nix.
- [bazel rules_rust](https://github.com/bazelbuild/rules_rust) (858 ★): Official Bazel rules for Rust: hermetic, fine-grained action caching, crate_universe dependency generation and remote execution at monorepo scale.
- [BuildBuddy](https://github.com/buildbuddy-io/buildbuddy) (811 ★): Open-source Bazel build-event viewer, result store and remote cache/RBE backend used to accelerate rules_rust builds.
- [bazel-remote](https://github.com/buchgr/bazel-remote) (794 ★): Standalone REAPI HTTP/gRPC remote build cache for Bazel and other remote-execution clients, caching Rust actions from rules_rust.
- [buildfarm](https://github.com/buildfarm/buildfarm) (782 ★): Open-source Bazel remote caching and remote execution service usable with rules_rust.
- [crate2nix](https://github.com/nix-community/crate2nix) (528 ★): Generates Nix expressions that build a Cargo project crate-by-crate, so unchanged crates come from the Nix binary cache instead of being rebuilt.
- [cargo2nix](https://github.com/cargo2nix/cargo2nix) (469 ★): Generates granular Nix derivations per Rust crate so Nix's store/binary cache can reuse unchanged dependencies.
- [reindeer](https://github.com/facebookincubator/reindeer) (279 ★): Imports crates from crates.io/git and generates Buck2 build rules so Rust dependencies benefit from Buck2's cache and remote execution.
- [nix-cargo-integration](https://github.com/yusdacra/nix-cargo-integration) (217 ★): flake-parts/dream2nix module that builds Cargo projects with Nix and reuses cached artifacts.
- [flakebox](https://github.com/rustshop/flakebox) (149 ★): Nix + Cargo build integration that makes Rust builds reproducible and cacheable from a flake.
- [Buildbarn](https://github.com/buildbarn/bb-deployments) (140 ★): Scalable open-source Remote Execution API/CAS stack (bb-storage, bb-remote-execution, deployments) for remote Rust action caching and execution.
- [laze](https://github.com/kaspar030/laze) (87 ★): Declarative Ninja-based meta build system for large C/C++/Rust build matrices, designed for fast rebuilds.
- [tribuchet](https://github.com/Mic92/tribuchet) (63 ★): RBE-style remote build execution for Nix external builders, distributing Nix-based Rust builds across machines.
- [bob](https://github.com/numtide/bob) (17 ★): Experimental fast incremental builds on Nix that replay buildRustCrate derivations outside the sandbox with a content-addressed artifact cache and rustc incremental compilation.
- [Brokkr](https://github.com/jackthepunished/brokkr) (14 ★): Self-hosted distributed build and compute grid written in Rust that is REAPI v2 compatible.
- [rust-rules](https://github.com/becomeliminal/rust-rules) (9 ★): Rust build and test rules for the Please build system, enabling Please's caching and parallel hermetic builds for Rust targets.
- [bloomery](https://github.com/actionable-work/bloomery) (1 ★): Pure-Nix orchestration for Rust workspaces that invokes rustc directly and caches every intermediate target independently.
- [rules-rust](https://github.com/just-buildsystem/rules-rust) (1 ★): Rust rules for the just build system, adding cached, dependency-correct Rust library/binary/test builds.
- [rsconstruct](https://github.com/veltzer/rsconstruct) (1 ★): Rust-based fast build system with its own content-addressed incremental execution.
- [rmake](https://github.com/M5Devs/rmake) (0 ★): CMake-inspired, Ninja-backed Rust build system with a global artifact cache, pre-flight checks and native C/C++ interop.
- [CloudBuild](https://github.com/HaasStefan/cloudbuild) (0 ★): Cross-platform Rust build engine with deterministic manifests, kernel-observed pathsets, content-addressed action caching and provider-neutral remote storage.
- [ninja-rs](https://github.com/Orphis/ninja-rs) (0 ★): Ninja-compatible build executor written in Rust with Remote Execution API support for offloading build actions.
- [turbo-cache](https://github.com/tn819/turbo-cache) (0 ★): Bazel CAS/remote-cache server written in Rust, built for stability and low overhead in CI.
- [EngFlow](https://www.engflow.com): Commercial remote build execution and caching service for Bazel/Buck2-style builds, distributing and caching Rust actions.

### 11. Remote and distributed execution (16)

- [cargo-remote](https://github.com/sgeisler/cargo-remote) (215 ★): Cargo subcommand that ships a project to a remote SSH machine, builds there and copies artifacts back to reuse a warm remote target dir.
- [rch](https://github.com/Dicklesworthstone/remote_compilation_helper) (72 ★): Hook-based helper that intercepts cargo/gcc builds from coding agents and transparently runs them on worker machines.
- [OxideSwarm](https://github.com/DuongNAD/OxideSwarm) (7 ★): Turns the Macs, Windows PCs and Linux boxes you own into an encrypted compute grid for builds, tests and coding agents.
- [rcargo](https://github.com/igun997/rcargo) (3 ★): Builds and tests Rust on remote sandboxes (Instabox, Daytona, any SSH host) with an MCP server for coding agents.
- [rbs](https://github.com/RhizoNymph/rust-build-server) (3 ★): Cargo PATH shim that ships build/test invocations to a remote box over SSH or to a local resource-aware job server.
- [cargo tesseract](https://github.com/tristanpoland/Cargo-Tesseract) (2 ★): Offloads Rust compilation to remote high-performance build servers to accelerate local development.
- [cargo-distbuild](https://github.com/rinsane/cargo-distbuild) (1 ★): Distributed Rust compilation system with a content-addressable artifact store, worker pool and gRPC coordination.
- [cargo-plane](https://github.com/robinvandernoord/cargo-plane) (1 ★): Runs Cargo builds in the cloud on remote machines, keeping heavy Rust compilation off the local laptop.
- [crabfarm](https://github.com/rennerdo30/crabfarm) (1 ★): Distributes rustc across a peer-to-peer farm of your own machines (mutual TLS, Windows/macOS/Linux).
- [rustc-dist](https://github.com/estokes/rustc-dist) (0 ★): RUSTC_WRAPPER that distributes compile jobs across a cluster of machines using netidx, with latency-aware placement.
- [Farhand](https://github.com/Rayrsn/farhand) (0 ★): Zero-dependency remote build/test offloader that streams compiler logs and keeps persistent remote dependency caches.
- [crunch](https://github.com/Vikk-17/crunch) (0 ★): Drop-in cargo replacement that offloads Rust compilation to a remote server.
- [rargo](https://github.com/Clavigers/rargo2) (0 ★): Remote cargo where build/check/test/run execute on a build server sharing one incremental cache.
- [offshore](https://github.com/traumventures/offshore) (0 ★): Runs cargo and other builds on autoscaled cloud machines (AWS/OCI) with warm caches, presented as local commands.
- [acola](https://github.com/soylent-io/acola) (0 ★): Runs a Cargo build on a remote Unix host against the local source tree over FUSE, with remote-side caches.
- [cargo-rbe](https://github.com/ivucica/cargo-rbe) (0 ★): Experimental Cargo-as-planner prototype that sends compilation actions through the Remote Build Execution API for distributed execution and caching.

### 12. Compiler changes in rustc (10)

- [headstart](https://github.com/PowderworksCode/headstart) (198 ★): Experimental rustc patch that emits early metadata/.rmeta so dependent crates start type-checking before their dependencies finish.
- [ohm](https://github.com/astral-sh/ohm) (36 ★): Experimental fork of the whole Rust toolchain (with a matching Cargo fork) built for fast, highly parallel local development.
- [cargo-slicer](https://github.com/yijunyu/cargo-slicer) (15 ★): RUSTC_WRAPPER that computes a cross-crate call graph and skips codegen for functions proven unreachable, plus critical-path scheduling.
- [cacher](https://github.com/cordx56/cacher) (10 ★): Experimental faster Rust compiler that caches per-function type-checking results so small edits reuse unaffected analysis.
- [rust-compile-speed-patches](https://github.com/OmarAfet/rust-compile-speed-patches) (0 ★): Unmerged rustc/Cargo patches targeting very long source lines, huge functions, and skipping crates whose visible inputs did not change.
- [-Zcache-proc-macros](https://doc.rust-lang.org/unstable-book/compiler-flags/cache-proc-macros.html): Unstable rustc flag caching derive proc-macro invocations through the incremental system.
- [Relink Don't Rebuild](https://goals.rust-lang.org/2026/relink-dont-rebuild.html): Rust project goal/feature that hashes a crate's public API so dependents relink instead of recompiling when only internals changed.
- [Polymorphization](https://goals.rust-lang.org/2026/polymorphization.html): Rust Project Goal to generate one polymorphic version of generic functions instead of many monomorphisations, reducing codegen and link time.
- [Incremental Systems Rethought](https://goals.rust-lang.org/2026/incremental-system-rethought.html): 2026 Rust Project Goal to redesign rustc's incremental compilation system for better rebuild performance and robustness.
- [krabby](https://bal-e.org/speed/krabby/): Compiler-performance research project proposing large-scale changes to rustc's internal interfaces (parallelism, batching, data layout) for significant compile-time gains.

### 13. New compilers and compiler daemons (4)

- [blaze](https://github.com/indexable-inc/blaze) (3.2k ★): Incremental Rust build system that bypasses the normal cargo/rustc pipeline and claims builds up to 92x faster.
- [Relax](https://github.com/makepad/relax) (722 ★): Experimental Rust JIT and live compiler that runs code straight from source without invoking rustc, for near-instant edit-run loops.
- [rustd](https://github.com/DioxusLabs/rustd) (255 ★): Persistent Rust compiler daemon that keeps compilation state warm for much faster cargo builds.
- [hyprc](https://github.com/iglpm/hyprc) (0 ★): High-throughput Rust compiler for Igel's edit-compile-test loop that skips LLVM passes and borrow checking on the critical path.

### 14. Hot reloading and dynamic linking (19)

- [Subsecond (DioxusLabs) + ThinLink](https://github.com/DioxusLabs/dioxus/tree/main/packages/subsecond): Dioxus runtime hotpatching engine that patches a running Rust binary with only changed functions, enabling sub-second edit-reload cycles (used by dx serve).
- [hot-lib-reloader](https://github.com/rksm/hot-lib-reloader-rs) (763 ★): Reloads changed Rust code as a dylib inside a running app, giving near-instant feedback without restarts or full relinks.
- [Dexterous Developer](https://github.com/lee-orr/dexterous_developer) (221 ★, archived): Modular hot-reload system for the Bevy game engine that rebuilds and reloads only changed code into a running app.
- [rubicon](https://github.com/bearcove/rubicon) (177 ★): Dynamic-linking scheme for Rust cdylib crates that enables fast hot-reload iteration without full rebuilds.
- [cargo-add-dynamic](https://github.com/rksm/cargo-add-dynamic) (104 ★): Cargo command that wraps selected dependencies as dylibs so incremental rebuilds only relink a small shared library.
- [cargo-hot](https://github.com/hecrj/cargo-hot) (88 ★): `cargo run` with hot reloading built on Subsecond, from iced's author.
- [hotcode](https://github.com/alordash/hotcode) (83 ★): Library that adds #[hotreload] to functions and swaps rebuilt dylib code into a running Rust program.
- [ipbp](https://github.com/jkelleyrtp/ipbp) (70 ★, archived): In-place binary patching library used for runtime Rust hot-reloading, avoiding rebuild-and-relaunch cycles.
- [venus](https://github.com/ml-rust/venus) (53 ★): Reactive Rust notebook over standard .rs files with process isolation and instant compilation via Cranelift.
- [reloady](https://github.com/anirudhb/reloady) (23 ★): Simple, performant hot-reloading library for Rust (nightly) that swaps code in a running process.
- [cargo-dylib](https://github.com/TheAlgorythm/cargo-dylib) (2 ★): Cargo wrapper proof-of-concept that builds dependencies as dynamic libraries, making incremental relinking much faster.
- [chaud](https://github.com/TimNN/chaud) (1 ★): Hot-reloading library for Cargo workspaces, designed to make live code reload easy on Unix.
- [hmr](https://github.com/raviqqe/hmr) (1 ★): Hot Module Reloading library for Rust that swaps changed code into a running program.
- [libhotpatch](https://github.com/Dasaav-dsv/libhotpatch) (1 ★): Live code reloading and hot-patching for Rust shared libraries (.so/.dll) to avoid restarts during iteration.
- [reknot](https://github.com/exveria1015/reknot) (0 ★): Message-oriented Rust hot-reload framework keeping host-owned state, connections and typed handlers while swapping a logic crate after rebuilds.
- [ruwrite](https://github.com/yo-le-zz/ruwrite) (0 ★): Inspects and rewrites compiled Rust executables, including hot-patching functions and constants in a running process.
- [gpui-hot-reload](https://github.com/Graham-04/gpui-hot-reload) (0 ★): Native Rust hot reload for GPUI apps with a memory budget and state checkpoints.
- [cargo-refresh](https://github.com/berezovyy/cargo-refresh) (0 ★): Hot-reload tool that patches edited Rust code into an already-running process, preserving state and connections.
- [bevy dynamic_linking / bevy_dylib](https://bevy.org/learn/quick-start/getting-started/setup/): Builds Bevy (and its deps) as a dynamic library so iterative rebuilds relink instead of recompiling the engine statically.

### 15. Everything else (14)

- [bacon](https://github.com/Canop/bacon) (3.5k ★): Background `cargo check`/test runner that recompiles on save and surfaces errors immediately, shortening the edit loop.
- [watt](https://github.com/dtolnay/watt) (1.5k ★): Runs procedural macros as precompiled WebAssembly instead of compiling and executing them as native crates, cutting proc-macro build cost.
- [cargo-leptos](https://github.com/leptos-rs/cargo-leptos) (554 ★): Leptos build tool with hot reloading and incremental rebuilds aimed at faster web-development iteration.
- [Firebuild](https://github.com/firebuild/firebuild) (151 ★): Automatic build accelerator that intercepts libc/syscalls and replays deterministic commands; v0.8 added jobserver-aware Cargo/Rust support.
- [fasterthanlime/cargo-wrapper](https://github.com/fasterthanlime/cargo-wrapper) (4 ★): Small Cargo wrapper that rejects -p/--package, a flag combination that pessimises Cargo's build cache and forces extra rebuilds.
- [cargo-shepherd](https://github.com/aeiouofficial/rust_cargo_shepherd) (4 ★): Background daemon that coordinates every Cargo build open on a machine so parallel projects do not fight over CPU and locks.
- [wolfrs](https://github.com/Ahaduzzamankhan/wolfrs) (1 ★): Alpha Cargo-compatible package manager/toolchain whose WolfPilot adaptive build orchestrator aims to speed Rust builds.
- [jato](https://github.com/benmyles/jato) (1 ★): Cargo replacement that restores whole builds from a maintenance-free machine-wide cache across worktrees/branches, plus a parallel test runner and shared rust-analyzer daemon.
- [cargoless](https://github.com/IggyGG/cargoless) (0 ★): Repo-scoped dev-loop daemon keeping a warm rust-analyzer, content-addressing build inputs and skipping rebuilds when source state is unchanged.
- [Tamp.Cargo](https://github.com/tamp-build/tamp-cargo) (0 ★): Cargo CLI build driver in the Tamp ecosystem that front-ends Rust toolchain builds for caching and orchestration.
- [hyperc](https://github.com/RJ-Flash-Org/hyperc) (0 ★): Early-stage "Hyper Compiler" for Rust that combines a persistent daemon, a cache and build prewarming.
- [rust-rtpc](https://github.com/LoopyLuci/rust-rtpc) (0 ★): Persistent query-driven Rust pre-compiler daemon with a transactional VFS and sub-100ms incremental checking for agent/editor loops.
- [cargo-for-rust-rover](https://github.com/stepancheg/cargo-for-rust-rover) (0 ★): Cargo/rustc wrapper restricting workspace-wide check/build/clippy to configured package prefixes, cutting IDE feedback time.
- [rust-linker-concurrency](https://github.com/jschwe/rust-linker-concurrency) (0 ★): Wrapper that limits how many rustc linker invocations run at once, avoiding memory thrash and slow/failed parallel links.
