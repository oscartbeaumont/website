<!--
TODO: Talk about Cargo-native CAS system on nightly.

DRAFT NOTES (delete before publishing)
- Research was gathered by ~240 automated subagent runs (DeepSeek V4.1 Flash) that read READMEs, source, issue trackers and discussion threads for 226 tools. Every GitHub repo linked here was confirmed to exist via the GitHub API on 2026-12-08, but numbers, issue references and benchmark claims are as reported by the agents and should be spot-checked before publishing, especially for anything you quote directly.
- Raw per-tool research (JSON, one file per tool) lives in the session scratchpad: rust-build-tools/tools/*.json
- smeltr (specta-rs/smeltr) is your own project. It's listed in the catalogue neutrally; decide whether to disclose/expand.
- Star counts and dates are as of 2026-12-08.
-->

I have been a Rust developer for a while and as much as I always enjoyed the languages strict type-system and runtime performance. It has been my go to language for many things.

In my time working both personally and professionally I has seen a few too many work codebases compile times blow up to be happy with the current compile time. Rust's compile times have been the language's most consistent complaint for a decade.

With the advent of agents this has got so much worse. It's not uncommon to half my storage just from cleaning up `target` directories across my system.

{% embed https://x.com/oscartbeaumont/status/2092115821749563849 %}

In 2021 I worked on a file explorer and I remember having 45 second compile time which had the feedback cycle really tought. Earlier this year I worked on another application with 5 minute compile times. AI has allow code to be produced easier but when your project is so slow to compile it's hard to have the agent test it's own work and iterate on ideas which are the things the human has to focus on now. Even with async agents I want changes to be quick as that I can keep context in my head and spend the time tweaking the agent with my taste and preference to make the best project.

So what can we do about this? The community has been noticing this as a major problem and a massive amount of solutions have been launched.

{% embed https://x.com/carllerche/status/2130352678610010230 %}

Let's have a look at them and compare the design and performance so you know which is best for your own codebase. It explains where build time actually goes, why Rust is an unusually hostile language to build tooling for, and then walks through every category of tool, what each one actually does, how much you should trust it, and when it's worth reaching for.

## Invesigating all solutions

I started by sending agents to look at and organis all solutions.

{% embed https://x.com/oscartbeaumont/status/2130195072239194582 %}

## The problem

### Where the time goes

A `cargo build` is a DAG of _units_: one per crate, per profile, per target, plus one per build script compile and one per build script run. Each rustc invocation goes through roughly three phases:

1. **Frontend**: parsing, macro expansion (including running proc-macros), name resolution, type checking, trait solving, borrow checking, MIR construction. Historically single-threaded inside a single rustc process.
2. **Codegen**: monomorphisation (stamping out a copy of every generic function for every concrete type it's used with), then lowering to LLVM IR and running LLVM. Parallelised across _codegen units_ within a crate.
3. **Link**: the final binary (and every test binary, and every proc-macro dylib) is linked by an external linker, which also has to shuffle around enormous amounts of debug info.

Cargo provides crate-level parallelism and _pipelining_ (dependents can start type-checking as soon as a dependency's `.rmeta` metadata is emitted, before its codegen finishes). rustc provides crate-internal incremental compilation via its query system.

Which phase dominates depends entirely on what you're doing, and this is the single most important thing to understand before choosing a tool:

| Scenario                                      | What dominates                                                                  | What helps                                                             |
| --------------------------------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| **Cold build** (fresh clone, fresh CI runner) | Compiling hundreds of third-party crates: codegen + build scripts + proc-macros | Shared/remote caches, faster codegen backends, fewer dependencies      |
| **Incremental edit-compile loop**             | Recompiling the edited crate, re-checking dependents, _relinking_               | Faster linker, less debuginfo, Cranelift, smaller crates, hot-patching |
| **No-op / near no-op build**                  | Cargo's own fingerprint checking and process overhead                           | Daemons, better freshness checks                                       |
| **New worktree / branch switch**              | Rebuilding everything because `target/` is per-checkout and paths differ        | Path-normalised caches, target-dir cloning, shared build dirs          |
| **CI**                                        | Cold builds plus cache upload/download                                          | Remote caches, hermetic build systems, Docker layer tricks             |
| **`cargo check` in the editor**               | Frontend only                                                                   | Parallel frontend, fewer proc-macros, smaller crates                   |

A tool that's transformative for one row can make another row worse. sccache does nothing for the edit loop (it can't cache a crate you just edited) and makes cold builds _slower_ on a miss. Buck2 gives you remote execution but typically has a worse local edit loop than Cargo. Hot-patching gives you sub-second iteration but no artifact you can ship. Most of the confusion in this space comes from benchmarks measuring one row and marketing the result as if it applied to all of them.

### Why it got worse in 2026

Three things compounded:

- **Agents and worktrees.** Parallel coding agents each want their own checkout. Cargo's `target/` is per-checkout and its cache keys embed enough path information that a second worktree of the same commit rebuilds everything. A large share of the 2026 tools in this list exist purely to fix this one problem.
- **Agents are build-time sensitive.** A human tolerates a 40-second rebuild by context-switching. An agent loop that runs `cargo test` 200 times an hour turns build latency directly into wall-clock and token cost.
- **Agents can write build tools.** Many of the tools below were written largely by coding agents in days or weeks: 100k+ line codebases with a single human author, a few weeks of history and a few stars. Some are seriously engineered; some are scaffolds with ambitious READMEs. The same capability that created the demand also created the supply.

---

## Why build tooling for Rust is hard

Before looking at tools, it's worth being precise about why this is hard. Nearly every tool below lives or dies on how it handles these problems, and once you know them you can read any build tool's README and quickly find where it's cutting corners.

### 1. The unit of compilation is the crate, and crates are big

rustc compiles a whole crate at a time. Change one private function body and the crate's _SVH_ (Strict Version Hash) changes, which by default means every downstream crate re-runs at least its frontend, even though nothing it can observe changed. C and C++ have translation units and header-based early cutoff. Rust historically has neither. Incremental compilation helps _within_ a crate, but its state is local, path-bound, and not shareable.

This is why there's a Rust Project goal called [Relink, Don't Rebuild](https://goals.rust-lang.org/2026/relink-dont-rebuild.html), and why several new toolchains (blaze, rustd, Relax) abandon crate granularity entirely in favour of per-function caching.

### 2. Generics and monomorphisation put code in the wrong crate

`Vec<MyType>::push` isn't compiled in `alloc`; it's compiled in _your_ crate, the first time you use it with `MyType`. Every crate that uses `HashMap<String, Foo>` gets its own copy unless `-Zshare-generics` deduplicates it (and that only works against a common ancestor). The consequences:

- Code generation cost lands downstream, often at the very end of the dependency graph, where it serialises the build.
- A change to a generic function in a leaf library invalidates machine code in every consumer.
- Caching compiled code by "the crate that defined it" doesn't work; you have to cache "the crate that instantiated it", which depends on both crates' contents.
- Tools that want function-level caching have to give each monomorphised instance a stable identity independent of where it was instantiated. rustd does exactly this ("compile it from the point of view of the crate its name mentions").

The Rust Project's [polymorphization experiment](https://goals.rust-lang.org/2026/polymorphization.html) attacks this from the compiler side by merging instances with identical layout. It's currently a draft that doesn't handle `TypeId` correctly.

### 3. Absolute paths leak into everything

rustc bakes the absolute source path into `file!()`, panic locations, `#[track_caller]` locations, debuginfo, and incremental state. `CARGO_MANIFEST_DIR` and `OUT_DIR` are absolute. Proc-macros commonly read `CARGO_MANIFEST_DIR` to find files. So the same crate compiled in `/home/me/repo` and `/home/me/repo-worktree-2` produces _different bytes_. Every dependent that hashes its inputs then misses too, and the miss cascades down the graph.

Tools respond in one of three ways, each with a cost:

- **Remap paths** with `--remap-path-prefix` to a placeholder like `/forge-workspace`. Now cache hits work across checkouts, but panics, backtraces and `file!()` show fake paths, debuggers need a source map, and golden tests that print paths change. Forge, flint and mbx's opt-in `share_workspace_root` all take this path.
- **Normalise paths only in the cache key**, but restore artifacts that still contain the original checkout's paths. Debuginfo then points at a different worktree, which may be gone. This is mbx's default.
- **Make paths identical** by building in a fixed location: bind mounts and mount namespaces (ferry), symlinked target dirs (cargo-slot), or containers (supergreen, Nix). Correct, but platform-limited and operationally heavy.

### 4. Build scripts are arbitrary programs

`build.rs` can read any file, any environment variable, probe the network, shell out to `git`, check the time, or detect the host CPU. Cargo only knows what the script _declares_ through `cargo:rerun-if-changed` and `rerun-if-env-changed`, and lots of scripts under-declare. A tool that caches build script _outputs_ (mbx, kache, Tuist, corgi) is betting that declarations are complete. mbx's own docs list undeclared inputs it can't see, such as `git describe` output, dirty flags and build timestamps. A tool that _doesn't_ cache build scripts leaves a big chunk of every cold build uncached.

Build scripts also `cargo:rustc-cfg` and `cargo:rustc-env` their way into the compilation of the crate, so their output is a dependency of every compile.

### 5. C dependencies drag in a second toolchain

`-sys` crates compile C/C++ with the `cc` crate, `cmake`, or `bindgen` (which links libclang). Now your cache key needs the C compiler identity, include path resolution order (to catch header shadowing), `-march=native`, `__DATE__`/`__TIME__`, SDK versions, and system libraries found by `pkg-config`. Most Rust-specific caches either wrap `CC`/`CXX` too (mbx, kache, smeltr, Forge) or simply bypass crates with native links. Every new compiler (blaze, rustd, Relax) still shells out to the system `cc` for these. `ring`, `aws-lc-rs`, and `openssl-sys` show up again and again in issue trackers as the crates that break things.

### 6. Proc-macros are untracked code running inside the compiler

A proc-macro is a dylib loaded into rustc that can do anything: read files (sqlx reads a database, include-dir reads a directory tree), read env vars, or keep global state. None of that shows up in rustc's dep-info. Consequences:

- Compiler caches can't see a proc-macro's file reads, so a `.sql` file change can produce a stale hit. sccache documents this explicitly.
- `-Zcache-proc-macros`, which caches derive expansions in incremental state, is documented as unsound by design. One impure derive anywhere gives you a stale build, not an error.
- Alternative codegen backends can't easily compile proc-macros, because rustc must load them with the host ABI and unwinding. Forge and flint leave them on LLVM by default.
- Proc-macros are compiled for the host, and so is everything they depend on (`syn`, `quote`, `proc-macro2`), often in the dev profile at `opt-level = 0`. Heavy macro use means you're running unoptimised `syn` over your entire codebase. This is why `[profile.dev.build-override] opt-level = 3` sometimes helps and why dtolnay built watt.

### 7. Cargo's semantics are richer than they look

Reimplementing or wrapping Cargo means dealing with:

- **Feature unification.** Building `-p foo` and `-p bar` separately can enable different feature sets of a shared dependency, so the dependency is compiled twice. Whether a cache can share artifacts depends on whether you key on the unified feature set.
- **mtime-based freshness.** Cargo decides whether a local crate is dirty by comparing file mtimes with dep-info. `git checkout` sets mtimes to "now", so a restored `target/` looks stale. A whole micro-category of tools (cargo-hold, timelord, cargo-seed, cargo-warm, ferry) exists to forge mtimes. `-Zchecksum-freshness` fixes this upstream but makes no-op builds slower and is still nightly-only.
- **Private on-disk formats.** Fingerprints, unit hashes and directory layout aren't a stable API. Cinder, flint's replay and hurry all broke when Cargo changed layout or removed `--build-plan` (Cargo 1.93). Tools that read Cargo's internals live on a six-week treadmill.
- **One `RUSTC_WRAPPER` slot.** sccache, kache, mbx, cargo-rail and stow all want it, and they're mutually exclusive.

### 8. rustc's internals are unstable, and so is the ABI

Anything that plugs into rustc (codegen backends, custom drivers like cargo-rail's, MIR rewriting like cargo-slicer) uses `rustc_private` and must match one exact nightly. Forge and flint ship plugins for two or three specific toolchains and set `RUSTC_BOOTSTRAP=1` on stable. rustd links its own code into rustc-produced objects, so it has to agree with rustc on symbol mangling, type layout, vtable layout and `TypeId` hashing. It's pinned to exactly Rust 1.99.0. Every Rust release (every six weeks) also invalidates every compiler cache at once.

### 9. Caches are a supply-chain attack surface

A shared cache that returns compiled code for a hash is trusted to the same degree as your compiler. Most caches here verify content integrity (the blob matches its digest), but almost none verify _provenance_ (the blob was produced from the inputs the key claims). Anyone with write access can store arbitrary code under a key they computed. This matters a lot for CI caches that accept writes from pull requests. stow (keyless-signed public cache) and mbx-cache (OIDC-scoped write grants) are the exceptions that take this seriously.

---

## The categories

I've grouped the 226 items into fourteen families by _mechanism_, roughly ordered from "free and safe" to "replace your compiler".

1. [Configuration and first-party knobs](#1-configuration-and-first-party-knobs)
2. [Shrinking the dependency graph](#2-shrinking-the-dependency-graph)
3. [Faster linkers](#3-faster-linkers)
4. [Alternative codegen backends](#4-alternative-codegen-backends)
5. [Compiler caches (`RUSTC_WRAPPER`)](#5-compiler-caches-rustc_wrapper)
6. [Worktree and target-dir sharing](#6-worktree-and-target-dir-sharing)
7. [Cargo replacements with content-addressed stores](#7-cargo-replacements-with-content-addressed-stores)
8. [CI caching](#8-ci-caching)
9. [Hermetic build systems (Bazel, Buck2, Nix)](#9-hermetic-build-systems)
10. [Remote and distributed execution](#10-remote-and-distributed-execution)
11. [Compiler changes in rustc itself](#11-compiler-changes-in-rustc-itself)
12. [New compilers and compiler daemons](#12-new-compilers-and-compiler-daemons)
13. [Hot reloading and dynamic linking](#13-hot-reloading-and-dynamic-linking)
14. [Everything else (proc-macro precompilation, scheduling, feedback loops)](#14-everything-else)

A full catalogue of every tool, with links, is in the [appendix](#appendix-the-full-catalogue).

---

### 1. Configuration and first-party knobs

**Approach:** change how the stock toolchain behaves. No new software, no cache to get wrong.

**Do these first.** They're boring, they stack with everything else in this post, and for most projects they're worth more than any third-party tool.

#### Debuginfo

On most projects, debuginfo is the single biggest knob. Generating DWARF costs codegen time, and moving it around dominates link time. Measured gains from `line-tables-only` are typically 10–25% on clean builds and up to 25% on incremental rebuilds. cargo-wizard's author reports 30–40% faster incremental rebuilds from disabling it entirely.

```toml
[profile.dev]
debug = "line-tables-only" # backtraces still have file:line, debugger can't see variables

[profile.dev.package."*"]
debug = false # no debuginfo for dependencies at all
```

The tradeoff is silent: your debugger still stops at breakpoints, then shows no variables. Make sure your team knows you changed it.

`split-debuginfo = "unpacked"` (default on macOS since 1.53) avoids `dsymutil` and reduces linker work. On macOS in 2021 it took Cargo's own incremental build from 69s to 11s. On Linux with a fast linker the gain is often noise.

#### Linker

As of **Rust 1.90**, `x86_64-unknown-linux-gnu` uses the bundled `rust-lld` by default. The Rust blog measured a 7x faster link and 40% faster end-to-end incremental build on ripgrep. If you're on that target with a rustup toolchain, you already have it. Distro-packaged rustc doesn't. See [category 3](#3-faster-linkers) for going further.

#### Codegen units and build overrides

- `codegen-units`: more units means more parallel LLVM work but worse code. The default (16, or 256 incremental) is usually right for dev; past roughly the core count you're mostly adding overhead.
- `[profile.dev.build-override] opt-level = 3`: compiles build scripts, proc-macros and their dependencies optimised. It helps if proc-macro _execution_ dominates: one synthetic serde-heavy workload saw ~21%, while a real async-stripe build saw ~2%. It's a net loss for small projects because `syn` and friends get compiled twice. Measure before you adopt it.

#### Nightly-only compiler flags

- **Parallel frontend** (`-Zthreads=N`, being renamed `--jobs-frontend`). It's on by default on nightly since `nightly-2026-11-14`, with 2 threads. The rustc-perf numbers are impressive for a single crate built from scratch (`cargo check` 22% faster at 2 threads, 44% at 8), but end-to-end whole-graph gains are much smaller (around 15% at 8 threads) because Cargo already saturates your cores early in the build. It shines on the long serial tail where one huge crate is building alone. Too many threads causes contention, and there's a history of hangs and ICEs with incremental. It's sound in the sense that nobody has reported miscompiles.
- **`-Zshare-generics`**: reuse monomorphisations from upstream crates instead of regenerating them. Already on by default for non-optimised builds. Sharing hides function bodies from LLVM, so optimised builds don't use it.
- **`-Zhint-mostly-unused`** / Cargo `[hints] mostly-unused`: tells rustc to defer codegen of a crate's non-generic functions to the crates that actually call them. It's huge for API-surface crates where you use a tiny slice: the call-for-testing post measured `windows` with all features going from 3m48s to 2m55s and `x11rb` halving. It's harmful when misapplied, because functions used in several places get compiled in each, and the final crate becomes a serial bottleneck.
- **`resolver.feature-unification = "workspace"`**: unify features across the whole workspace so building `-p foo` then `-p bar` doesn't recompile shared dependencies. A first-party, narrower version of cargo-hakari.
- **`-Zchecksum-freshness`**: content hashes instead of mtimes for freshness. This is a correctness feature, not a speed one. No-op builds get slower (1.2x–2.45x on aws-sdk-rust), but CI cache restores and checkouts stop triggering spurious rebuilds.

#### Platform

On Windows, **Dev Drive** (ReFS plus a trusted flag that detaches antivirus filters) gives meaningful wins for any filesystem-heavy build. Microsoft cites up to 30% for C# builds. Nobody has published a Rust-specific benchmark. Excluding `target/` and `~/.cargo` from real-time antivirus scanning is the poor man's version.

#### Generators and measurement

- **[cargo-wizard](https://github.com/kobzol/cargo-wizard)** (kobzol, 1.1k ★) writes these settings for you from templates. It's honest and low-risk. On stable it's mostly `debug = 0`.
- Ignore the "make Rust fast" config wrappers (**fleet**, **rustm**, **fast-rust-dev**, **cargo-accelerate**, **cslim**, **ohmyrust**). They write ten lines of `.cargo/config.toml` and some do it destructively. fleet, the most-starred at 2.4k, overwrites your config and exits 0 when the build fails.

Measure before and after. `cargo build --timings` gives you an HTML timeline of every unit and is the single most useful diagnostic. [cargo-llvm-lines](https://github.com/dtolnay/cargo-llvm-lines) finds monomorphisation bloat, which is where most "outline the non-generic inner function" wins come from: serde_json's compile time went from 40s to 28s after acting on its output. `-Zmacro-stats` and `-Ztime-passes` show you how much proc-macros expand to and which compiler phases take time.

---

### 2. Shrinking the dependency graph

**Approach:** compile less code.

| Tool                                                                                                                                                     | What it does                                                                                                              |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| [cargo-machete](https://github.com/bnjbvr/cargo-machete) (1.4k ★)                                                                                        | Finds unused dependencies by text search. Fast and imprecise: you'll need an ignore list.                                 |
| [cargo-shear](https://github.com/Boshen/cargo-shear) (587 ★)                                                                                             | Same goal, parses source with rust-analyzer's parser. Fewer false positives; also finds misplaced dev-deps.               |
| [cargo-udeps](https://github.com/est31/cargo-udeps) (2.2k ★)                                                                                             | Actually compiles (`cargo check` + binary dep-info) to see which deps were used. More accurate, needs nightly.            |
| [cargo-unused-features](https://github.com/TimonPost/cargo-unused-features), [cargo-features-manager](https://github.com/ToBinio/cargo-features-manager) | Turn off dependency features you don't need, validated by compiling.                                                      |
| [cargo-hakari](https://github.com/guppy-rs/guppy/tree/main/tools/cargo-hakari)                                                                           | Generates a "workspace-hack" crate that forces one unified feature set across the workspace, so shared deps compile once. |

The first four are pure hygiene: they can't produce a wrong build, and they help every scenario. Run cargo-shear or machete in CI.

cargo-hakari deserves a warning. On Oxide's Omicron it gave up to 1.7x cumulative improvement across a series of commands, and individual commands up to 100x by eliminating redundant rebuilds. But it makes **cold builds bigger and slower**, because every package now gets the union of all features. One small CLI's clean release build went from 126s to 436s and pulled in five times as many crates. It's for large workspaces where people build different subsets all day, not for small projects. The first-party `feature-unification = "workspace"` setting is a lighter-weight alternative once it stabilises.

---

### 3. Faster linkers

**Approach:** replace the link step with a faster, more parallel implementation. No cache, so no cache bugs. Every link redoes the full work, just faster.

The link step is the floor of your edit loop: every incremental rebuild of a binary ends with a full link of everything. For large binaries with lots of debuginfo, it can be the majority of the incremental rebuild.

| Linker                                                                                                                                                                                                                                                                                                                             | Platforms                          | Status                                      | Notes                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **rust-lld**                                                                                                                                                                                                                                                                                                                       | Default on x86_64 Linux since 1.90 | Stable, shipped                             | The baseline. Already a big win over GNU ld.                                                                                                                                                                                                                                                           |
| **[mold](https://github.com/rui314/mold)**                                                                                                                                                                                                                                                                                         | ELF (Linux)                        | 17.8k ★, mature; 3.0 is a full Rust rewrite | Massively parallel. Reports 4.9x faster than lld on large C++ links. For a typical Rust project already on lld, expect 1–2x on the link and a few percent end-to-end. Memory hungry (20–37 GiB on the largest links).                                                                                  |
| **[Wild](https://github.com/wild-linker/wild)**                                                                                                                                                                                                                                                                                    | ELF; Wasm in progress              | 4.2k ★, pre-1.0, fast-moving                | From-scratch parallel linker in Rust, designed with eventual incremental linking in mind. Its benchmarks show it beating mold on rust-analyzer (119ms vs 261ms), while mold's benchmarks show mold winning on huge debug links. Both are configuration-sensitive. No incremental mode in releases yet. |
| Apple **ld-prime**                                                                                                                                                                                                                                                                                                                 | Mach-O                             | Default since Xcode 15                      | Already fast; it's why mold's macOS fork (sold) and zld were archived.                                                                                                                                                                                                                                 |
| **[Bald](https://github.com/kevinheavey/bald)**                                                                                                                                                                                                                                                                                    | ELF, Mach-O, PE, Wasm              | v1.0.1, 65 ★, ~1M lines of AI-written Rust  | Drop-in parallel linker _plus an incremental relink cache_ that patches the previous output. Author reports 1.56x geomean over mold 3.0. One author, two months public, main branch often broken.                                                                                                      |
| [reld](https://github.com/forge-ci/reld), [qld](https://github.com/KarpelesLab/qld), [oxld](https://github.com/SARDONYX-sard/oxld), [peregrine](https://github.com/elcoosp/peregrine), [Peony](https://github.com/coleleavitt/peony), [blinker](https://github.com/blasrodri/blinker), [hyprlnk](https://github.com/iglpm/hyprlnk) | Various                            | Days to months old, 0–25 ★                  | Experimental linkers; several (Peony, blinker, peregrine) are incremental/resident-daemon designs.                                                                                                                                                                                                     |

**Soundness:** Linkers fail loudly. A bad link usually crashes or doesn't run, rather than producing subtly wrong code. The real risks are semantic: mold and lld deviate from GNU ld on archive member selection order and linker script support. If you link kernels or embedded firmware with `SECTIONS` scripts, stay on GNU ld or lld.

**Choose:** On Linux, try Wild or mold. It's one config line and trivially reversible:

```toml
# .cargo/config.toml
[target.x86_64-unknown-linux-gnu]
linker = "clang"
rustflags = ["-C", "link-arg=--ld-path=wild"] # or =mold
```

On macOS you're already on ld-prime. On Windows, `rust-lld` instead of `link.exe` is the main lever.

The interesting frontier is **incremental linking**: patching the previous binary instead of relinking from scratch. Bald ships it, Wild is designing it, and rustd and Subsecond do a version of it (see categories 12 and 13). This is where the next big edit-loop win will come from, because it attacks the cost that every other tool leaves behind.

---

### 4. Alternative codegen backends

**Approach:** keep rustc's frontend (parsing, type checking, borrow checking, monomorphisation) but replace LLVM with something faster. Loaded via `-Zcodegen-backend`, so it's nightly-only or needs `RUSTC_BOOTSTRAP` tricks.

The ceiling here is set by how much of your build is LLVM. For debug builds, LLVM is often 30–60% of rustc's time. The frontend stays, and so does the link.

#### [rustc_codegen_cranelift](https://github.com/rust-lang/rustc_codegen_cranelift) (cg_clif)

The official one: 2.2k ★, maintained by bjorn3, shipped as a rustup component (`rustc-codegen-cranelift-preview`). It lowers MIR directly to Cranelift IR.

```toml
# Cargo.toml, nightly only
cargo-features = ["codegen-backend"]

[profile.dev]
codegen-backend = "cranelift"
```

- **Gains:** The 2026 project goal measured incremental Zed builds 5–12% faster than LLVM end-to-end, and single-crate compilation 10–15% faster on average, up to 30%. The win is in codegen; your frontend and linker are unchanged.
- **Tradeoffs:** Runtime code is roughly LLVM `-O1` at best, with no inliner. No LTO, no coverage, and unwinding is off by default, so `Drop` is skipped during a panic and `catch_unwind` doesn't work. SIMD intrinsics are incomplete. There are real miscompile bugs: volatile loads and stores can be merged or deleted when optimising, which breaks MMIO.
- **Use it for:** dev builds on nightly, where you don't depend on `catch_unwind` and don't care how fast debug code runs. A common pattern is Cranelift for your crates and LLVM for dependencies via per-package profile overrides.

#### [rustc_codegen_gcc](https://github.com/rust-lang/rustc_codegen_gcc)

This is **not a speed tool**, and I've included it because people assume it is. It exists to target platforms LLVM doesn't support. Codegen is serialised (libgccjit isn't thread-safe), so it's structurally slower than LLVM.

#### [TPDE](https://github.com/tpde2/tpde)

A research backend framework from TU Munich (689 ★). It takes LLVM IR and does instruction selection, register allocation and encoding in a single pass, skipping LLVM's Machine IR entirely. It reports 10–20x faster than LLVM `-O0` codegen on SPEC with similar code quality, but because it's backend-only, end-to-end C/C++ builds get ~17% faster. No debug info. Interesting because rustc could adopt it without lowering MIR again.

#### [Forge](https://github.com/0xtlt/forge) and [flint](https://github.com/Ataraxy-Labs/flint)

Both appeared in the last month and share a codebase. flint carries "Copyright The Forge Authors" notices. Each pairs:

1. **A new codegen backend** with its own SSA IR, optimiser (inlining, GVN, LICM, a loop vectoriser), register allocator and machine-code encoders for AArch64 and x86-64. It writes Mach-O/ELF directly, and does its own whole-program "LTO" via sidecar IR files next to each rlib.
2. **A content-addressed per-crate cache** installed as `RUSTC_WRAPPER`, with CoW restores and workspace path remapping (see category 5).

They're aimed at **release builds**, not the debug loop. flint's headline is cold `--release` builds of 102 popular repos: aggregate 8906s down to 3804s (2.34x), with 82 of the 90 that both toolchains built getting more than 5% faster. ruff went from 375s to 74s, uv from 453s to 97s. Forge reports codegen ~5x faster than LLVM and release builds costing about the same as an LLVM debug build.

**This is where you must think hardest about soundness.** A cache bug gives you a stale build. A backend bug gives you a binary that compiles, links, and is _silently wrong_. Forge shipped miscompiles in its first week: `_addcarry_u64` lowered to `abort` (breaking num-bigint), `#[used]` statics silently dropped, `#[ctor]` constructors not running. flint's own pre-publication audit found SIGSEGVs, a `checked_add` returning `Some(0)`, and stack slot corruption on 100% safe Rust. All were fixed before the public push, but the regression suite is about eight programs plus a templated fuzzer. Both fall back to LLVM per crate on _compile-time_ failure, which doesn't help with wrong code. Runtime performance is roughly at LLVM parity on Forge's own geomean (≈1.07x slower) and worse on external reports. Debug info is line tables only.

Both also have the toolchain lock-in every backend has: they're pinned to specific nightlies, with prebuilt plugins for two or three host targets.

**Verdict:** Impressive engineering and genuinely large release-build wins. If you're building release artifacts repeatedly in CI and can tolerate risk, try them with `--llvm` as the escape hatch, and run your test suite against the output. Don't ship binaries from them yet without serious differential testing.

[nanorust](https://github.com/nanocodexyz/nanorust) (3 days old) and [crabbit](https://github.com/montaglue/crabbit) (an MLIR-style research backend) belong to the same family but aren't usable.

---

### 5. Compiler caches (`RUSTC_WRAPPER`)

**Approach:** Cargo invokes the wrapper instead of rustc for every unit. The wrapper hashes everything that could affect the output. On a hit it restores the stored outputs; on a miss it runs rustc and stores them. Cargo stays fully in charge of resolution, features and scheduling.

This is the largest category, and the one where 2026 changed the most. The design space has converged on a recognisable "modern" shape:

- **Key** = compiler identity + normalised argv + env vars rustc actually read (from dep-info's `# env-dep:` lines) + content hashes of every source file rustc read (from dep-info) + content hashes of every `--extern` artifact.
- **Two-phase lookup**: you don't know which files rustc will read until it runs, so record the input set from the previous compile and use it as a "prediction" for the next lookup.
- **Path normalisation**: replace workspace, target, `CARGO_HOME` and sysroot paths with placeholders so worktrees share keys.
- **CoW restores**: `clonefile` on APFS, `FICLONE` on btrfs/XFS. Restores cost no disk and almost no time. This is the key enabler for worktree workflows.
- **Fail closed**: anything the tool can't model (unknown flags, response files, `-C target-cpu=native`) bypasses the cache and runs rustc.

| Tool                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | ★       | Age      | Distinguishing feature                                                                                                                                                    | Remote?                                                          | Notes                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **[sccache](https://github.com/mozilla/sccache)**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | 8.1k    | 2016     | The incumbent. Daemon, many storage backends (S3, GCS, Redis, GHA, WebDAV), distributed compilation (sccache-dist).                                                       | Yes                                                              | Doesn't cache bin/dylib/proc-macro crates or incremental crates. Misses are slower than plain rustc. 0.20 (Nov 2026) added `SCCACHE_BASEDIRS` for cross-checkout hits. |
| **[kache](https://github.com/kunobi-ninja/kache)**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | 1.9k    | Feb 2026 | Reflink restores, caches executables and build-script runs, daemon with scheduler, C/C++/CUDA shims.                                                                      | Yes (S3)                                                         | Very correctness-conscious (35 cache-key version bumps so far, each a full cold rebuild). Authors report a 10.75x warm Firefox build.                                  |
| **[mr-boxington](https://github.com/jdx/mr-boxington)** (mbx)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | 914     | Aug 2026 | Caches **workspace crates and build-script runs**, shares rustc incremental state across CI runners, owns `target/` with disk budgets, machine-wide CPU/memory scheduler. | Yes (S3, [mbx-cache](https://github.com/jdx/mr-boxington-cache)) | From the author of mise. Replaces `cargo` on PATH. Disk-heavy (3 GB vs rust-cache's 1.3 GB).                                                                           |
| **[cargo-rail](https://github.com/loadingalias/cargo-rail)**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | 233     | Nov 2025 | Custom rustc driver that **observes** every file read (including proc-macro reads), linker lookups and library search. ~197 distinct bypass reasons.                      | No                                                               | Arguably the most rigorous key in the category. No benchmarks published, on principle. Installs globally.                                                              |
| [zccache](https://github.com/forge-ci/zccache) / [soldr](https://github.com/forge-ci/soldr)                                                                                                                                                                                                                                                                                                                                                                                                                                                      | 30 / 18 | 2026     | Daemon with in-memory metadata cache and file watcher.                                                                                                                    | No                                                               | Claims ~1ms hits vs sccache's ~170ms. The daemon becomes a bottleneck under high parallelism.                                                                          |
| [stow](https://github.com/water-rs/stow)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | 1       | Feb 2026 | Signed **public** prebuilt-crate cache plus local cache.                                                                                                                  | Public                                                           | The only tool with a real supply-chain trust model. Unadopted.                                                                                                         |
| [tinymold](https://github.com/tinyhumansai/tinymold), [naspeed](https://github.com/dacsang97/naspeed), [trucker](https://github.com/alfredjeanlab/trucker), [DamasMus](https://github.com/excsn/damasmus), [cargo-reapi](https://github.com/TamedTornado/cargo-reapi), [forklift](https://github.com/paritytech/forklift), [vcache](https://github.com/Unto-Labs/vcache), [nanocompile](https://github.com/justrach/nanocompile), [sccache-wrapper](https://github.com/moriyoshi/sccache-wrapper), [smeltr](https://github.com/specta-rs/smeltr) | 0–29    | 2024–26  | Variations on the modern shape.                                                                                                                                           | Mixed                                                            | Mostly single-author, weeks old.                                                                                                                                       |
| **Hosted:** [depot cargo](https://depot.dev/changelog/2025-06-30-depot-cargo-command), [Namespace](https://namespace.so/docs/integrations/sccache), [Tuist](https://tuist.dev/blog/2026/11/13/rust-support), [BoringCache](https://boringcache.com/rust-build-cache)                                                                                                                                                                                                                                                                             | –       | –        | sccache (or a custom wrapper, for Tuist) pointed at a vendor's storage.                                                                                                   | Yes                                                              | depot cargo is literally sccache behind a WebDAV endpoint. Depot's own Zed benchmark shows a _slower_ warm build.                                                      |

**What a compiler cache can't do:** help the edit loop. You just changed the crate, so it misses. Everything downstream of it misses too, because its `--extern` hash changed. That's the crate-granularity problem again. In tinymold's own benchmarks, a one-line edit takes 0.53s without it and 0.55s with it. mbx's edit benchmarks are flat or slightly slower. Caches win on **cold builds, new worktrees, branch switches and CI**.

**Soundness ranking.** The key question is "what inputs can it not see?":

- Proc-macro file and env reads are invisible to dep-info for sccache, kache and mbx. cargo-rail and Tuist's recorded-read mode observe them.
- Build-script caching (mbx, kache, corgi, Tuist) trusts `rerun-if-*` declarations.
- `-C target-cpu=native` keyed as the literal string `"native"` will serve code built for a different CPU from a shared remote cache. mbx does this on the Rust side.
- Hardlink restores (mbx's fallback) make outputs read-only, which breaks plain `cargo` afterwards.

**Choose:**

- _CI, mixed C/C++/Rust, distributed compilation, maximum maturity_ → **sccache**.
- _Many worktrees on one machine, want workspace crates and build scripts cached too_ → **mbx** or **kache**. mbx is more invasive (owns `target/`, shims `cargo`) but caches more. kache is less invasive and has a longer correctness track record.
- _Paranoid about correctness_ → **cargo-rail** (but measure, since it publishes no numbers).

---

### 6. Worktree and target-dir sharing

**Approach:** don't cache individual compilations. Instead, make a new worktree start with a warm `target/` by cloning, sharing or leasing an existing one, then fix up Cargo's freshness metadata so it believes the clone.

This is the "agents and worktrees" category, nearly all of it from the last few months. It works because Cargo's target dirs are mostly relocatable. Cargo doesn't hash absolute paths into unit hashes, and registry/git dependency sources never appear in dep-info. So the only things to repair are mtimes of workspace files and, sometimes, absolute paths baked into incremental state and debuginfo.

| Tool                                                                                                                                                                                                                                                                                                                                                           | Mechanism                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **[ferry](https://github.com/patwrall/ferry)**                                                                                                                                                                                                                                                                                                                 | Builds a warm "base" per commit inside a user+mount namespace where the checkout is always mounted at the same path, then CoW-clones that base into new worktrees, stamping mtimes only after byte-comparing each file. Paths are genuinely identical, so incremental state works. Linux with unprivileged userns only. Reports first edit after spawn at 6–10x faster than a cold worktree (ripgrep 1.1s vs 7.1s, rust-analyzer 7.7s vs 74s). |
| [cargo-warm](https://github.com/amxv/cargo-warm), [cargo-seed](https://github.com/samoylenkodmitry/cargo-seed)                                                                                                                                                                                                                                                 | CoW-clone a sibling worktree's target dir, verify file equality against git blobs, rebase mtimes. cargo-seed runs automatically from a `post-checkout` hook. On ext4 the "clone" is a full copy of a 10–50 GB directory.                                                                                                                                                                                                                       |
| [cargo-pool](https://github.com/louisponet/cargo-pool), [cargo-slot](https://github.com/ntedvs/cargo-slot), [Oxide](https://github.com/inflatable-cookie/oxide), [epicenter](https://github.com/TheAnalist/epicenter), [Warm](https://github.com/theblixguy/warm-worktrees), [cargo-worktree-budget](https://github.com/goldenmonkeyrnd/cargo-worktree-budget) | Pools of target dirs leased to worktrees, often behind a symlink so the path is stable.                                                                                                                                                                                                                                                                                                                                                        |
| [cargo-hold](https://github.com/Ellipsis-Labs/cargo-hold), [timelord](https://github.com/bearcove/timelord) (fasterthanlime)                                                                                                                                                                                                                                   | Just the mtime fix: record content hash → mtime, restore matching mtimes after checkout. Use them with any CI cache that restores `target/`.                                                                                                                                                                                                                                                                                                   |
| **[huacnlee/cargo](https://github.com/huacnlee/cargo)** (308 ★)                                                                                                                                                                                                                                                                                                | A _Cargo fork_ that moves build output to `$CARGO_HOME/targets/<repo-hash>` shared by all worktrees and clones of a repo, with a machine-wide dependency cache and LRU GC. Author reports five worktrees of a 525-crate workspace taking 1.6 min and 5.1 GB instead of 8.5 min and 33.6 GB. Edits are 0.5–1s slower.                                                                                                                           |
| **Upstream:** [Cargo build-dir and shared cache](https://doc.rust-lang.org/cargo/reference/build-cache.html)                                                                                                                                                                                                                                                   | Cargo 1.91+ splits `build-dir` (intermediates) from `target-dir` (artifacts); 1.100 gives each unit a self-contained directory, and a content-addressed per-user artifact store with reflink/hardlink dedup is landing. **As of today it saves disk but makes builds 0% faster**: the unit-restoring cache is unimplemented. When it lands, it obsoletes much of this category.                                                                |

**Soundness:** Cargo stays authoritative, so failures mostly degrade to rebuilds rather than wrong builds. The exception is mtime forgery: if the tool marks a file fresh that actually differs, Cargo skips the rebuild. The careful tools (ferry, cargo-seed, cargo-warm) byte-compare before stamping. The risk is in the details, and these are all weeks-old, single-author projects that read Cargo-private formats.

**Choose:** If you run many agents in worktrees on Linux with btrfs/XFS, ferry is the most rigorous. Otherwise, a path-normalising compiler cache (mbx, kache) gets most of the benefit with less magic, and is easier to remove.

---

### 7. Cargo replacements with content-addressed stores

**Approach:** use Cargo only for dependency resolution (or not at all), then plan and execute every rustc invocation yourself against a machine-wide content-addressed store. This gives the tool full control over keys, paths, scheduling and what gets cached, at the price of reimplementing Cargo semantics.

| Tool                                                                                                                                                                                                                                                                                                                                                                                                                                              | ★   | Notes                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **[corgi](https://github.com/ConradIrwin/corgi)** (Conrad Irwin, Zed)                                                                                                                                                                                                                                                                                                                                                                             | 70  | Uses `cargo --unit-graph`, then runs rustc and build scripts itself, with SHA-256 action keys and verified read-set manifests. Machine-wide cache. Careful key design. No benchmarks; one reported Android regression. LTO silently disabled, so not for release builds. |
| [mitts](https://github.com/alex09x/mitts)                                                                                                                                                                                                                                                                                                                                                                                                         | 7   | Full Cargo-replacing DAG executor with ~1,500 tests and a Cargo parity harness. Author reports building 12 worktrees at once in 13 min vs 76 min with Cargo.                                                                                                             |
| [Igel](https://github.com/iglpm/igel), [Artificer](https://github.com/manaforged/artificer), [kiln](https://github.com/heicfast/kiln), [Tong](https://github.com/swarnimarun/tong), [rmake](https://github.com/M5Devs/rmake), [jato](https://github.com/benmyles/jato) (syscall-observing), [Oak Oil](https://github.com/oakoliver/oak-oil), [fRust](https://github.com/Seggys116/frust), [QuickRust](https://github.com/machinefabric/quickrust) | 0–5 | Experimental; several (kiln, Igel's install path) don't currently run.                                                                                                                                                                                                   |
| **[Cinder](https://github.com/CapSoftware/cinder)** (Cap)                                                                                                                                                                                                                                                                                                                                                                                         | 101 | Cargo stays in charge, but Cinder validates whether a command can be skipped entirely and patches Mach-O binaries in place. 11–17x faster no-op builds. macOS only, and depends on undocumented Cargo internals that have already broken once.                           |
| [justrust](https://github.com/1jehuang/justrust)                                                                                                                                                                                                                                                                                                                                                                                                  | 36  | Cargo front end plus portable dependency cache, speculative prebuild daemon and **hosted remote compilation** on vendored Cargo/rustc forks. Its headline 3.41x compares a hosted 24-core server against a laptop.                                                       |

**Soundness:** Better _potential_ soundness than wrappers, since content hashing is everywhere and there are no mtime games. In practice, though, every reimplementation of Cargo drifts: cfg evaluation, feature resolution, `links` handling, rpath, `MACOSX_DEPLOYMENT_TARGET` defaults, LTO. A replacement that disagrees with Cargo builds something slightly different from what `cargo build` would, and you may not notice.

**Choose:** These are research-grade. corgi is the one to watch. Keep `cargo` as the authoritative build in CI.

---

### 8. CI caching

**Approach:** save and restore directories, Docker layers or compiler caches between CI runs.

| Tool                                                                                                                                                                                                                                                                                                      | Approach                                                                                                                            | Notes                                                                                                                                                                   |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **[Swatinem/rust-cache](https://github.com/Swatinem/rust-cache)** (2k ★)                                                                                                                                                                                                                                  | GitHub Actions cache of `~/.cargo` + `target/` (dependencies only), keyed on lockfile, toolchain and env.                           | The default for GitHub Actions. Only caches third-party deps by design: your crates always recompile. Subject to GitHub's 10 GB per-repo limit and eviction.            |
| **[sccache-action](https://github.com/Mozilla-Actions/sccache-action)**                                                                                                                                                                                                                                   | sccache with the GHA cache backend.                                                                                                 | Per-crate granularity, but chatty (one request per crate) and subject to GHA rate limits. Under matrix concurrency, a large fraction of writes can be silently dropped. |
| **[cargo-chef](https://github.com/LukeMathWalker/cargo-chef)** (2.8k ★, 5.7M downloads)                                                                                                                                                                                                                   | Docker: builds a "recipe" of manifests + lockfile, compiles deps in one layer, then your code in the next.                          | The standard for Dockerised Rust. One layer for all deps, so any lockfile change rebuilds them all. Slower on a cold cache.                                             |
| [cargo-build-deps](https://github.com/nacardin/cargo-build-deps), [cargo-wharf](https://github.com/denzp/cargo-wharf) (abandoned)                                                                                                                                                                         | Older Docker-layer approaches.                                                                                                      |                                                                                                                                                                         |
| **[supergreen / cargo-green](https://github.com/fenollp/supergreen)**                                                                                                                                                                                                                                     | Each rustc call becomes a BuildKit build with a generated Dockerfile; BuildKit's CAS caches per crate and can export to a registry. | Clever and hermetic, but needs Docker/BuildKit and is Linux-only.                                                                                                       |
| [Leafwing cargo-cache](https://github.com/Leafwing-Studios/cargo-cache), [raviqqe/cargo-cache](https://github.com/raviqqe/cargo-cache), [BoringCache](https://boringcache.com/rust-build-cache), [WarpBuild](https://warpbuild.com/), [Clipper](https://github.com/clipper-registry/cache/tree/main/rust) | Directory snapshots, hosted caches, VM disk snapshots.                                                                              |                                                                                                                                                                         |
| [hurry](https://github.com/attunehq/hurry)                                                                                                                                                                                                                                                                | Remote cache keyed on Cargo's unit hash.                                                                                            | **Dead**: the company pivoted, and it can't run on Rust ≥1.93 because Cargo removed `--build-plan`. A cautionary tale about depending on Cargo internals.               |

**Choose:** On GitHub Actions, rust-cache is the low-effort baseline. Add sccache with a real S3 bucket (not the GHA backend) once workspace crates dominate, or mbx if you also want build scripts and incremental state cached. For Docker, use cargo-chef. Pair any `target/` restore with cargo-hold so mtimes don't defeat it.

---

### 9. Hermetic build systems

**Approach:** stop using Cargo as the build system. Describe every crate as a target in a language-agnostic build graph. rustc is invoked directly in a sandbox with declared inputs, and actions are cached by content hash, locally and remotely.

This is how Google, Meta and other large companies build Rust. It gives you **remote caching and remote execution that actually work**, polyglot builds, and correctness by construction: an undeclared dependency fails to compile. The price is that you leave the Cargo ecosystem's ergonomics behind.

| System                                                                                                                                                                                                                     | Rust support                         | Notes                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **[Bazel](https://github.com/bazelbuild/rules_rust) + rules_rust**                                                                                                                                                         | Mature, pre-1.0 (0.75)               | `crate_universe` generates targets for crates.io deps. Has rmeta pipelining. No intra-crate incremental compilation, so small edits to big crates can be slower than Cargo. No `cargo check` equivalent. rust-analyzer integration needs extra setup. A known cache-key bug: transitive sources read by `format_args!` inside a dependency's macros aren't declared inputs. |
| **[Buck2](https://github.com/meta/buck2) + [Reindeer](https://github.com/facebookincubator/reindeer)**                                                                                                                     | What Meta uses for its Rust monorepo | Daemon with an incremental computation graph (DICE), 0.1s no-op builds, REAPI remote execution. Reindeer converts `Cargo.lock` into Buck targets, but every crate with a `build.rs` needs a hand-written fixup. Local edit loop is often worse than Cargo. No stable releases.                                                                                              |
| [Please](https://github.com/thought-machine/please) + [rust-rules](https://github.com/becomeliminal/rust-rules), [justbuild](https://github.com/just-buildsystem/rules-rust), [Pants](https://github.com/pantsbuild/pants) | Niche                                | Pants doesn't actually compile Rust.                                                                                                                                                                                                                                                                                                                                        |
| [moon](https://github.com/moonrepo/moon)                                                                                                                                                                                   | Task runner                          | Caches whole `cargo` _tasks_ by input hash and runs only affected projects. Coarse but cheap to adopt.                                                                                                                                                                                                                                                                      |

**REAPI servers** (remote cache and execution for Bazel, Buck2 and Pants): [NativeLink](https://github.com/TraceMachina/nativelink) (Rust, source-available FSL licence), [BuildBuddy](https://github.com/buildbuddy-io/buildbuddy), [Buildbarn](https://github.com/buildbarn/bb-deployments), [buildfarm](https://github.com/buildfarm/buildfarm), [bazel-remote](https://github.com/buchgr/bazel-remote), [EngFlow](https://www.engflow.com) (commercial). Several of the newer Cargo-world caches (tinymold, cargo-rbe, cargo-reapi, objfs) also speak REAPI.

**Nix** sits in between: hermetic like Bazel, but usually still running Cargo inside derivations.

| Tool                                                                                                                                                                            | Granularity                               | Notes                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **[crane](https://github.com/ipetkov/crane)** (1.5k ★)                                                                                                                          | Two derivations: all deps, then your code | The most popular. Simple, reuses Cargo's own target dir. Any lockfile change rebuilds all deps.                                                                              |
| [naersk](https://github.com/nix-community/naersk), [nix-cargo-integration](https://github.com/yusdacra/nix-cargo-integration), [flakebox](https://github.com/rustshop/flakebox) | Same two-layer idea                       |                                                                                                                                                                              |
| **[crate2nix](https://github.com/nix-community/crate2nix)**, [cargo2nix](https://github.com/cargo2nix/cargo2nix), [bloomery](https://github.com/actionable-work/bloomery)       | One derivation per crate                  | Real per-crate binary-cache sharing across projects. Cold builds are slower (`codegen-units=1` for determinism, no pipelining), and every toolchain bump rebuilds the world. |
| [bob](https://github.com/numtide/bob) (numtide)                                                                                                                                 | Per-crate, outside the sandbox            | Replays Nix derivations with rustc incremental and rmeta pipelining for a fast dev loop. Experimental; not hermetic.                                                         |
| [Attic](https://github.com/zhaofengli/attic), [tribuchet](https://github.com/Mic92/tribuchet)                                                                                   | Binary cache / remote builders            | Infrastructure, not acceleration.                                                                                                                                            |

**Choose:** Bazel or Buck2 only if you already have (or want) a polyglot monorepo and a team to own the build. Nix with crane if you're already on Nix for reproducibility. These are organisational decisions, not something to adopt because you want faster Rust builds.

---

### 10. Remote and distributed execution

**Approach:** run the build somewhere with more cores.

Three distinct designs:

1. **Whole-command offload**: rsync the source to a big machine, run `cargo` there with a persistent `target/`, rsync artifacts back. Simple and correct, because Cargo is still authoritative. It can't share work across developers, and pays sync latency every time.
   - [cargo-remote](https://github.com/sgeisler/cargo-remote) (the original, abandoned), [crunch](https://github.com/liamaharon/crunch), [cargo-plane](https://github.com/robinvandernoord/cargo-plane), [rcargo](https://github.com/igun997/rcargo), [Farhand](https://github.com/Rayrsn/farhand), [cargo-tesseract](https://github.com/tristanpoland/Cargo-Tesseract)
   - **[rch](https://github.com/Dicklesworthstone/remote_compilation_helper)** (72 ★) is the agent-era version. A Claude Code / Codex hook intercepts build commands and dispatches them to a scored pool of SSH workers. It addresses CPU contention from many local agents; per-invocation overhead is significant for small builds.
   - [offshore](https://github.com/traumventures/offshore) (autoscaled cloud VMs with warm slots), [acola](https://github.com/soylent-io/acola) (FUSE-projects your live tree to the remote, so no sync), [OxideSwarm](https://github.com/DuongNAD/OxideSwarm), [rbs](https://github.com/RhizoNymph/rust-build-server)
2. **Per-crate distribution**: a `RUSTC_WRAPPER` that ships each rustc invocation to a worker pool.
   - **sccache-dist** (the mature one, used for Firefox), [crabfarm](https://github.com/rennerdo30/crabfarm) (peer-to-peer), [rustc-dist](https://github.com/estokes/rustc-dist), [cargo-distbuild](https://github.com/rinsane/cargo-distbuild), [cargo-rbe](https://github.com/ivucica/cargo-rbe) (REAPI client), [rargo](https://github.com/Clavigers/rargo2)
   - Limited by Rust's critical path. Crates depend on each other's metadata, so you can't fan out a long dependency chain, and shipping rlibs back and forth is bandwidth-heavy.
3. **REAPI remote execution** via Bazel or Buck2 (category 9). The most effective, but requires adopting a hermetic build system.

**Choose:** A beefy remote dev box (or offshore/acola-style projection) beats all the distributed approaches for most teams. sccache-dist if you're at Firefox scale.

---

### 11. Compiler changes in rustc itself

**Approach:** make rustc itself faster or smarter. This is the long-term fix, and in 2026 the Rust Project has an unusually ambitious slate of build-performance goals. Most of these aren't usable today, but they define which third-party tools will become obsolete.

| Change                                                                                                  | Status                                     | What it does                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Parallel frontend**                                                                                   | Nightly default (2 threads) since Nov 2026 | See [category 1](#1-configuration-and-first-party-knobs).                                                                                                                                                                                                                                                                                                                                                   |
| **[Relink, Don't Rebuild](https://goals.rust-lang.org/2026/relink-dont-rebuild.html)** (RDR)            | 2026 goal, accepted MCP, draft PRs         | Compute a hash of a crate's _public API_ (everything reachable from rmeta). If a change doesn't alter it, dependents skip recompilation and just relink. Zed's internal prototype: `check` 8s → 1.2s, `build` 20s → 2.8s. This directly attacks the "private edit rebuilds the world" problem. Under-inclusion silently miscompiles, and span sensitivity means adding a `dbg!` may still trigger rebuilds. |
| **[Polymorphization](https://goals.rust-lang.org/2026/polymorphization.html)**                          | 2026 goal, draft PR, unfunded              | Merge monomorphised instances that only differ in types with identical layout. Estimated 30%–2x on post-mono work. Currently unsound around `TypeId`.                                                                                                                                                                                                                                                       |
| **[Incremental Systems Rethought](https://goals.rust-lang.org/2026/incremental-system-rethought.html)** | 2026 goal, RFC closed                      | Stop discarding the whole incremental cache when command-line flags change, so switching between `check` and `build` doesn't start over.                                                                                                                                                                                                                                                                    |
| **`-Zcache-proc-macros`**                                                                               | Nightly                                    | Cache derive expansions in incremental state. 10–32% on serde-heavy no-op re-checks. Unsound by design: no purity check.                                                                                                                                                                                                                                                                                    |
| **`-Zhint-mostly-unused`**                                                                              | Nightly                                    | See category 1.                                                                                                                                                                                                                                                                                                                                                                                             |
| **Cargo build cache**                                                                                   | Partially landed                           | See category 6.                                                                                                                                                                                                                                                                                                                                                                                             |

**Out-of-tree compiler patches:**

- **[headstart](https://github.com/PowderworksCode/headstart)** (198 ★): emits an "early rmeta" after item signatures are checked but _before_ function bodies are type-checked, so dependents start sooner. It's a deeper version of Cargo's pipelining. Reports up to 54% faster `cargo check` on rust-analyzer, median ~20%. You need to build a patched rustc and Cargo yourself, and there's one known incremental bug.
- **[ohm](https://github.com/astral-sh/ohm)** (Astral): a complete forked toolchain (rustc, Cargo, clippy, rustfmt) built with PGO and BOLT. It enables the public-API hash (RDR), `-Zthreads=8`, cached relinks and cross-worktree sharing by default. Reports 2.36x faster end-to-end over replayed dev sessions. The README says plainly that it **may be unsound** and should never be used for CI, releases or final test results. That candour is worth noting: it's the honest version of what several other tools are implicitly doing.
- [cargo-slicer](https://github.com/yijunyu/cargo-slicer): a custom rustc driver that replaces MIR bodies it believes are unreachable with `Unreachable`. A wrong guess means the crashing binary compiles successfully. Research, with questionable benchmarks.
- [rust-compile-speed-patches](https://github.com/OmarAfet/rust-compile-speed-patches), [cacher](https://github.com/cordx56/cacher) (memoises borrow-check results), [krabby](https://bal-e.org/speed/krabby/) (a from-scratch frontend designed for item-level parallelism; currently parses with `syn` and nothing more).

---

### 12. New compilers and compiler daemons

**Approach:** throw away crate-at-a-time batch compilation. Keep a warm process holding the whole program's semantic state, and compile and cache at **function granularity**, patching or JIT-executing the result.

This is the most radical category, and where the most dramatic edit-loop numbers come from. It's also where soundness is weakest, because these tools reimplement large parts of the language.

#### [blaze](https://github.com/indexable-inc/blaze) (Indexable, YC F26), 3.2k ★

A from-scratch Rust compiler and build driver: its own frontend, trait solver, borrow checker, non-LLVM backend (AArch64 mature, x86-64 lagging), linker, and a fork of `std` pinned to one nightly. No Cargo, no rustc.

- **Mechanism:** item-granular content-addressed compilation. The unit of reuse is a function, type, impl, macro call or test. Each result is keyed by normalised tokens plus a "read list" of every query it observed, _including negative observations_ ("this impl doesn't exist"), and stored in an append-only CAS shared across all worktrees on the machine. Keys exclude paths and formatting. `run` and `test` execute through a lazy JIT that compiles only functions actually reached, with witness-table generics to avoid eager monomorphisation.
- **Claimed speed:** 19–83x faster one-function rebuilds than Cargo (helix 6.84s → 82ms, bevy 22.8s → 884ms). Those are **v1 numbers**: v1 was a different architecture that wrapped Cargo and used rust-analyzer plus Cranelift. No public scoreboard exists for the current v2. Cold builds are at parity with Cargo, not faster.
- **Soundness:** The design is the most principled in this post: a formal invariant, plus runtime checks for key omissions. The issue tracker is unusually candid about cache-key bugs that have already happened (compiler identity missing from proc-macro keys, LTO inputs missing). More seriously for an agent loop, there are open bugs where `blaze test` reports a pass with exit 0 after a `compile_error!`, `--jit` exits 0 without type checking, and there's no `--features` flag, so cfg-gated code is never compiled.
- **Tradeoffs:** One pinned nightly. AArch64 only in releases (x86-64 Linux install fails). Default `build` output is a JIT launcher, not a normal binary. Memory-heavy.
- **Verdict:** A serious, well-funded bet on vertical integration. Interesting as a fast pre-check alongside Cargo on Apple Silicon. Don't let it be the only gate on a merge.

#### [rustd](https://github.com/DioxusLabs/rustd) (Dioxus Labs), 255 ★

A compiler daemon built on **rust-analyzer's** semantic database (salsa). It adds the missing last stage: lowering rust-analyzer's monomorphised MIR to Cranelift (or LLVM), one function at a time.

- **Mechanism:** On first build, Cargo and rustc build dependencies, build scripts and proc-macros normally, and rustd records the link line. After that, rustd compiles only workspace crates, function by function, into an object linked _ahead_ of rustc's rlibs (first definition wins). On edit it either relinks a small patch object or **splices**: appends new code segments to the already-linked executable and overwrites each changed function's entry with a jump. Functions live in a content-addressed store shareable across worktrees and machines via S3.
- **Claimed speed:** On real projects after a one-line edit: ripgrep 1.28s → 0.36s, fd 0.52s → 0.17s, hyperfine 0.36s → 0.15s. The 10x+ numbers come from a synthetic 200-crate workspace designed to stress crate granularity. Cold builds are slower. On macOS under Cranelift, ripgrep was slower than Cargo.
- **Soundness:** Rigorous differential testing (2,686 of 2,690 rustc run-pass UI tests match; the fuzzer found 21 problems, 20 fixed). But two structural issues: rust-analyzer isn't a sound frontend, and **there's no borrow checker**, so rustd will build and run programs rustc rejects (use-after-move).
- **Tradeoffs:** Pinned to exactly Rust 1.99.0, since it must match rustc's unstable ABI, layout, mangling and `TypeId`. "Never falls back": one unsupported function anywhere fails the build. Memory use goes up to 9.4 GB on dioxus-cli. Last commit Oct 2026.
- **Verdict:** An excellent demonstration that function-granular codegen works, and the clearest exposition of the ABI-coupling problem. Not something to depend on.

#### [Relax](https://github.com/makepad/relax) (Makepad), 722 ★

A whole-toolchain **JIT**: lexing, macro expansion, trait solving, borrow checking (lazily, in the background), optimisation and machine code generation in-process. `relax run` executes a Cargo package without producing a binary. Functions compile on first call and tier up as they get hot. Reports a large game going from clean checkout to first frame in 11s vs ~3 min for Cargo, and 0.2–3.6s hot patches. It explicitly doesn't inherit Rust's safety guarantees, because borrow checking may finish after code has run, and it never produces artifacts. It's a live-coding environment, not a build tool.

#### Others

- [cargo-refresh](https://github.com/berezovyy/cargo-refresh): rust-analyzer plus Cranelift persistent compiler with append-and-jump patching of a running process.
- [hyprc](https://github.com/iglpm/hyprc): from-scratch debug compiler, no borrow checking. Can't print to stdout yet.
- [vixen](https://vixen.rs/): CAS + sandboxed build system. No proc-macros or build scripts.
- [rust-rtpc](https://github.com/LoopyLuci/rust-rtpc): scaffold.
- [cargoless](https://github.com/IggyGG/cargoless): warm rust-analyzer daemon for agent loops.

**The common thread:** every one of these gets its speed by **not doing something rustc does**, or doing it lazily: borrow checking, full monomorphisation, crate-granular invalidation, or producing a standalone binary. That's the right tradeoff for an inner loop, and the wrong one for anything that has to be trusted. Run them _alongside_ `cargo check`, never instead of it.

---

### 13. Hot reloading and dynamic linking

**Approach:** don't rebuild the program; patch the running one. Or split the program into dynamic libraries so a rebuild only relinks a small piece.

#### Hot-patching

- **[Subsecond](https://github.com/DioxusLabs/dioxus/tree/main/packages/subsecond) + ThinLink** (Dioxus, via `dx serve`). On edit, `dx` replays the exact rustc invocation for just the tip crate, then "thin-links" only the changed object against a cached archive of everything else into a patch dylib. The running process `dlopen`s it and atomically swaps a jump-table pointer. It never rewrites live code or suspends threads, which is a real design improvement over Detours-style patching. Sub-500ms patches. It depends on brittle toolchain internals (deleting Cargo fingerprint files, replaying raw rustc argv, parsing symbol tables), and changing struct layouts or adding globals requires a restart. **[cargo-hot](https://github.com/hecrj/cargo-hot)** (hecrj, iced) and [gpui-hot-reload](https://github.com/Graham-04/gpui-hot-reload) package Subsecond for other frameworks. [ipbp](https://github.com/jkelleyrtp/ipbp) was the archived research prototype.
- **[hot-lib-reloader](https://github.com/rksm/hot-lib-reloader-rs)** (763 ★): the classic approach. Split code you want to iterate on into a `dylib` crate, reload it when it changes. It doesn't make compilation faster (the crate is still compiled and linked), but it skips restarting the process and losing state. Changing a function signature segfaults. [hotcode](https://github.com/alordash/hotcode), [chaud](https://github.com/TimNN/chaud), [dexterous_developer](https://github.com/lee-orr/dexterous_developer) (archived, Bevy ECS state migration), [reloady](https://github.com/anirudhb/reloady), [libhotpatch](https://github.com/Dasaav-dsv/libhotpatch) and [reknot](https://github.com/exveria1015/reknot) are variations.

#### Dynamic linking for faster links

- **[Bevy `dynamic_linking`](https://bevy.org/learn/quick-start/getting-started/setup/)**: compile the whole engine into one dylib so your game only links against it. Bevy's docs call it "the most impactful compilation time decrease", with measured 2x incremental gains. With mold the win can vanish or reverse, and it adds launch time from 300k+ exported symbols.
- [cargo-add-dynamic](https://github.com/rksm/cargo-add-dynamic), [cargo-dylib](https://github.com/TheAlgorythm/cargo-dylib): generic "make this dependency a dylib" wrappers.
- `-C prefer-dynamic`: link std dynamically.
- [rubicon](https://github.com/bearcove/rubicon) (fasterthanlime): makes it _possible_ to split a program into independent cdylib modules with deduplicated globals. Link times dropped from 12–20s to under a second for modules. Explicitly "cursed".
- [venus](https://github.com/ml-rust/venus): notebook cells as cdylibs against a prebuilt "universe" rlib, with optional Cranelift.

**Choose:** If you're building a GUI or game, Subsecond via `dx` or cargo-hot is the biggest edit-loop win available today on stable Rust. For everything else, a fast linker gets you most of what dynamic linking used to.

---

### 14. Everything else

- **Precompiled proc-macros: [watt](https://github.com/dtolnay/watt)** (dtolnay). Proc-macros compiled to WebAssembly and executed by an interpreter embedded in the macro crate, so users never compile `syn`. It's sandboxed and deterministic by construction, which is genuinely valuable for caching. But expansion is roughly 100x slower (one `#[derive(Deserialize)]` took 9ms native vs 1.4s interpreted), and the last release was in 2023. The idea lives on in proposals for rustc-native Wasm proc-macros, which would also fix the "proc-macros are untracked" problem from earlier.
- **Resource governance:** [wolfrs](https://github.com/Ahaduzzamankhan/wolfrs), [cargo-shepherd](https://github.com/aeiouofficial/rust_cargo_shepherd), [rust-linker-concurrency](https://github.com/jschwe/rust-linker-concurrency) and mbx's built-in scheduler stop concurrent Cargo processes from OOMing the machine. With many agents running, this matters: mbx measured six overlapping jobs going from 67s with 172 concurrent compilers to 55s with its scheduler. [cargo-sidestep](https://github.com/ScriptedAlchemy/cargo-sidestep) routes around Cargo's file locks.
- **Feedback loop, not build speed:** [bacon](https://github.com/Canop/bacon) (3.5k ★) runs `cargo check` on save. It makes nothing faster, but you see errors sooner.
- **Process-level caching:** [Firebuild](https://github.com/firebuild/firebuild) intercepts libc via `LD_PRELOAD` and caches _any_ process, including the whole of `cargo build`. Reports librsvg clean rebuilds going from 38s to 2.8s. It's source-available with paid commercial licences and needs SIP disabled on macOS. [jato](https://github.com/benmyles/jato) does the same with seccomp.

---

## Choosing a tool

Start with category 1 and stop when you're fast enough. In order of effort-to-payoff:

**Everyone, today, on stable:**

1. `debug = "line-tables-only"` and `debug = false` for dependencies.
2. On Linux: Wild or mold (on top of the default rust-lld). On Windows: rust-lld and Dev Drive.
3. Run `cargo build --timings`, then cargo-shear or cargo-machete, and look at cargo-llvm-lines output for your heaviest crates.
4. On GitHub Actions: Swatinem/rust-cache. In Docker: cargo-chef.

**If you're on nightly:** 5. Cranelift for dev builds (with LLVM for dependencies if runtime speed matters). 6. Parallel frontend, `-Zhint-mostly-unused` for giant API crates, workspace feature unification.

**If your problem is many checkouts or agents:** 7. A path-normalising compiler cache with CoW restores: mbx (most complete) or kache (less invasive). On Linux with btrfs/XFS, look at ferry. 8. Watch Cargo's upstream build cache, which will eventually subsume most of this.

**If your problem is CI:** 9. sccache with a real S3 bucket, or mbx with mbx-cache, so workspace crates and build scripts are cached too. 10. If you're a large polyglot monorepo with a build team: Bazel or Buck2 with remote execution.

**If your problem is the GUI/game edit loop:** 11. Subsecond (`dx serve`) or cargo-hot; Bevy's `dynamic_linking`.

**If you want to live on the edge:** 12. Forge or flint for release-build codegen (run your tests on the output). blaze, rustd or Relax as a fast pre-check alongside, never instead of, `cargo check`. ohm if you accept its own "may be unsound" warning.

### A soundness cheat-sheet

How bad is it when the tool is wrong?

| Failure mode                             | Tools                                                                                 | Severity                             |
| ---------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------ |
| Spurious rebuild                         | Nix, Bazel, Buck2, checksum-freshness, mtime fixers (conservative direction)          | Annoying                             |
| Link error / crash at startup            | Linkers, dylib splitting, share-generics                                              | Obvious                              |
| Stale artifact from incomplete cache key | All compiler caches, Cargo replacements, worktree sharing, `-Zcache-proc-macros`, RDR | Subtle: you test old code            |
| Compiler accepts invalid code            | rustd, Relax (lazy borrowck), hyprc, blaze (open bugs)                                | Subtle: CI must still run rustc      |
| Silent miscompile                        | Codegen backends (Cranelift, Forge, flint, TPDE), cargo-slicer, polymorphization      | Worst: wrong behaviour in production |

---

## Closing thoughts

A few patterns stand out from looking at 226 of these.

**The architecture has converged.** Independently, a dozen projects arrived at the same design: content-addressed per-unit store, dep-info-derived input sets, path placeholders, reflink restores, fail-closed bypasses. sccache's 2016 design is the ancestor. The 2026 generation mostly differs in what it's willing to cache (build scripts? workspace crates? incremental state?) and how it handles paths. Cargo's own build-cache work is heading to the same place, and when it lands with the per-user unit cache, much of categories 5–7 becomes redundant.

**The big wins need finer granularity than the crate.** Every tool that keeps rustc's crate-at-a-time model hits a floor: an edit to a crate recompiles it and re-checks everything downstream. The tools with 10x+ edit-loop numbers (blaze, rustd, Relax, Subsecond, ohm's public-API hash) all break crate granularity somehow. The upstream version of this is Relink, Don't Rebuild, and it's the most important item on the Rust Project's list.

**Trust is the real constraint, not speed.** It's now fairly easy to build something 10x faster than Cargo for a specific scenario by skipping work. The hard part is knowing when skipping is safe. The best projects here (cargo-rail, blaze, ohm, rustd, Forge's docs) are explicit about their soundness boundary and fail loudly when they hit it. Be wary of any tool whose README lists speedups but not failure modes.

**Most of these won't exist in a year.** More than half the tools in this list are under six months old, have under ten stars and a single author, and were substantially written by agents. That isn't a criticism. Some are excellent, and the exploration is valuable. But it means you should pick tools that are easy to _remove_: config changes, linkers, `RUSTC_WRAPPER` caches. Be cautious with anything that replaces `cargo` on your PATH, moves your `target/` directory, or becomes the thing your CI trusts.

---

## Appendix: the full catalogue

Every item found during research, grouped by category. ★ and dates are from the GitHub API on 2026-12-08; "—" means not a GitHub repo (docs, flags, services). Archived repos are marked.

### 1. Configuration & first-party knobs (35)

| Tool                                                                                                                              | What it does                                                                                                                                                         | ★      | Created    | Last push  |
| --------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ---------- | ---------- |
| [rustc parallel frontend](https://github.com/rust-lang/rust/issues/113349)                                                        | rustc's parallel front-end (parsing, name resolution, type/borrow checking across threads), now default on nightly and worth up to ~44% on single-crate checks.      | 122553 | 2010-06-16 | 2026-12-08 |
| [Cargo build analysis](https://github.com/rust-lang/cargo/issues/15844)                                                           | Unstable Cargo feature recording build sessions and adding `cargo report sessions/timings/rebuilds` for diagnosing unnecessary rebuilds.                             | 15894  | 2014-03-04 | 2026-12-07 |
| [fleet](https://github.com/suptejas/fleet)                                                                                        | Rust build tool that wraps cargo with sccache, lld and RAM disks, claiming up to 5x faster compiles.                                                                 | 2424   | 2022-04-14 | 2026-04-22 |
| [cargo-wizard](https://github.com/kobzol/cargo-wizard)                                                                            | Applies Cargo profile/config templates tuned for fast compile times (or runtime speed / binary size).                                                                | 1091   | 2024-03-03 | 2026-07-25 |
| [cargo-llvm-lines](https://github.com/dtolnay/cargo-llvm-lines)                                                                   | Counts LLVM IR lines per generic function so you can find and shrink the monomorphization bloat driving long codegen times.                                          | 533    | 2017-11-30 | 2026-08-19 |
| [ohmyrust](https://github.com/agnogad/ohmyrust)                                                                                   | Agent-oriented Rust CLI toolkit bundling build caching and fast-iteration setup so coding agents do not repeatedly rebuild or bloat target/.                         | 269    | 2026-12-05 | 2026-12-06 |
| [cargo-accelerate](https://github.com/khulnasoft/cargo-accelerate)                                                                | Zero-config CLI that diagnoses a Rust project's compile time and applies optimizations to Cargo config and Cargo.toml.                                               | 3      | 2026-06-30 | 2026-08-24 |
| [rustm](https://github.com/mew-sh/rustm)                                                                                          | Cargo wrapper that automatically stacks Cranelift for dev codegen, mold/lld for linking, LLVM for release, and PGO/BOLT.                                             | 3      | 2026-06-10 | 2026-06-10 |
| [fast-rust-dev](https://github.com/cs50victor/fast-rust-dev)                                                                      | Interactive CLI that inspects the machine and Cargo project and walks through build-speed/target-size changes one at a time with approval.                           | 3      | 2026-05-30 | 2026-06-08 |
| [cargo-chronoscope](https://github.com/ymw0407/cargo-chronoscope)                                                                 | Records Cargo's machine-readable build events into SQLite, diffs builds and posts a sticky per-branch build-time comment on PRs.                                     | 2      | 2026-04-16 | 2026-07-27 |
| [cargo-mux](https://github.com/broomstick-ai/cargo-mux)                                                                           | Lets many git worktrees share one Rust build cache when several coding agents build the same project concurrently.                                                   | 0      | 2026-12-05 | 2026-12-05 |
| [hyprcross](https://github.com/iglpm/hyprcross)                                                                                   | Cross-compiles and cross-tests Rust natively on the host with target SDKs/sysroots and hyprlnk, avoiding Docker/VM overhead.                                         | 0      | 2026-10-14 | 2026-11-11 |
| [tamp.sccache](https://github.com/tamp-build/tamp-sccache)                                                                        | RUSTC_WRAPPER around sccache adding S3/Azure/GCS/Redis/GitHub-Actions-cache backends for shared Rust compile caching.                                                | 0      | 2026-05-13 | 2026-11-21 |
| [cargoscope](https://github.com/techdevfun/cargoscope)                                                                            | Parses cargo build --timings output, ranks the cheapest build-time fixes and detects build scripts that rerun every time.                                            | 0      | 2026-11-02 | 2026-11-11 |
| [cargo-build-trace](https://github.com/darkraider01/Cargo-build-trace)                                                            | Prototype that reconstructs the build critical path from cargo -Zbuild-analysis logs to find what to optimise.                                                       | 0      | 2026-10-22 | 2026-10-23 |
| [-Zshare-generics](https://doc.rust-lang.org/nightly/unstable-book/compiler-flags/share-generics.html)                            | Nightly flag letting a crate share generic instantiations with downstream crates instead of re-monomorphizing them; on by default at opt-level 0.                    | —      | —          | —          |
| [cargo build-std](https://doc.rust-lang.org/cargo/reference/unstable.html#build-std)                                              | Unstable Cargo feature that rebuilds std/core/alloc from source with your flags/profile, enabling optimized std for dev builds and avoiding prebuilt-std mismatches. | —      | —          | —          |
| [hint-mostly-unused](https://blog.rust-lang.org/inside-rust/2025/07/15/call-for-testing-hint-mostly-unused/)                      | Nightly rustc attribute/flag telling the compiler an item is rarely used, deferring codegen of a crate's API items until downstream actually uses them.              | —      | —          | —          |
| [-Zchecksum-freshness](https://doc.rust-lang.org/cargo/reference/unstable.html#checksum-freshness)                                | Nightly Cargo flag deciding staleness by hashing file contents instead of mtimes, which makes restored target caches actually reusable.                              | —      | —          | —          |
| [Workspace feature unification](https://doc.rust-lang.org/cargo/guide/build-performance.html)                                     | `[resolver] feature-unification = "workspace"` keeps the same dependency features active regardless of which package you build, eliminating incidental rebuilds.     | —      | —          | —          |
| [debug = "line-tables-only"](https://doc.rust-lang.org/cargo/guide/build-performance.html)                                        | Cargo profile setting trimming debuginfo for workspace members and disabling it for dependencies, speeding codegen, linking and disk use.                            | —      | —          | —          |
| [split-debuginfo](https://doc.rust-lang.org/cargo/reference/profiles.html#split-debuginfo)                                        | Cargo profile setting ("unpacked"/"packed") that moves DWARF out of the final link, sharply cutting debug-build link time.                                           | —      | —          | —          |
| [embed-bitcode = false](https://doc.rust-lang.org/rustc/codegen-options/index.html#embed-bitcode)                                 | Stops embedding LLVM bitcode in rlibs when LTO is not used, reducing codegen work and target directory size.                                                         | —      | —          | —          |
| [codegen-units](https://doc.rust-lang.org/cargo/reference/profiles.html#codegen-units)                                            | Splitting a crate into more codegen units lets LLVM parallelize codegen, trading some runtime optimization for faster builds.                                        | —      | —          | —          |
| [Cargo `build-override` profile with `opt-level = 3`](https://doc.rust-lang.org/cargo/reference/profiles.html#build-dependencies) | Compiles build scripts and proc macros optimized so they execute faster during the build, paying off in macro-heavy projects.                                        | —      | —          | —          |
| [-C prefer-dynamic](https://doc.rust-lang.org/rustc/codegen-options/index.html#prefer-dynamic)                                    | Links libstd dynamically instead of statically, reducing link time and link work on rebuilds.                                                                        | —      | —          | —          |
| [cargo -Zavoid-dev-deps](https://doc.rust-lang.org/nightly/cargo/reference/unstable.html#avoid-dev-deps)                          | Nightly Cargo flag that skips resolving/building dev-dependencies for plain `cargo build`, shrinking the build graph.                                                | —      | —          | —          |
| [-Zgitoxide](https://doc.rust-lang.org/nightly/cargo/reference/unstable.html#gitoxide)                                            | Nightly Cargo flag using the gitoxide implementation for Git operations, speeding dependency fetches for git-sourced crates.                                         | —      | —          | —          |
| [Cargo sparse registry protocol](https://blog.rust-lang.org/inside-rust/2023/01/30/cargo-sparse-protocol/)                        | Sparse HTTP index protocol (default since Cargo 1.70) that removes the full crates.io git-index clone from dependency resolution.                                    | —      | —          | —          |
| [cargo build --timings](https://doc.rust-lang.org/cargo/reference/timings.html)                                                   | Built-in per-crate, per-phase timing report (HTML) used to find the real bottleneck before optimizing a build.                                                       | —      | —          | —          |
| [-Zmacro-stats](https://doc.rust-lang.org/unstable-book/compiler-flags/macro-stats.html)                                          | Nightly rustc flag measuring how much code each macro expands to, exposing proc-macro/derive bloat that slows compilation.                                           | —      | —          | —          |
| [-Ztime-passes](https://doc.rust-lang.org/unstable-book/compiler-flags/time-passes.html)                                          | Nightly rustc flag printing per-pass timings, including run_linker, so you can see whether codegen or linking dominates.                                             | —      | —          | —          |
| [-Zbinary-dep-depinfo](https://doc.rust-lang.org/unstable-book/compiler-flags/binary-dep-depinfo.html)                            | Unstable rustc flag fingerprinting binary dependencies so unrelated changes don't force full rebuilds.                                                               | —      | —          | —          |
| [-Zmir-opt-level=0](https://doc.rust-lang.org/unstable-book/compiler-flags/mir-opt-level.html)                                    | Disables MIR optimization passes for debug builds, cutting frontend work when runtime performance does not matter.                                                   | —      | —          | —          |
| [Windows Dev Drive](https://learn.microsoft.com/en-us/windows/dev-drive/)                                                         | ReFS-based Windows volume with Defender performance mode; Microsoft reports roughly 20-30% faster Rust builds when target/ and CARGO_HOME live on one.               | —      | —          | —          |

### 2. Shrinking the dependency graph (6)

| Tool                                                                           | What it does                                                                                                                                                         | ★    | Created    | Last push  |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | ---------- | ---------- |
| [cargo-udeps](https://github.com/est31/cargo-udeps)                            | Uses nightly rustc to find unused dependencies that can then be deleted from the build graph.                                                                        | 2156 | 2019-08-26 | 2026-10-22 |
| [cargo-machete](https://github.com/bnjbvr/cargo-machete)                       | Finds unused dependencies so they can be removed from Cargo.toml, shrinking build work.                                                                              | 1418 | 2021-10-24 | 2026-12-07 |
| [cargo-shear](https://github.com/Boshen/cargo-shear)                           | Detects and removes unused or misplaced dependencies so Cargo stops building crates and features the project does not need.                                          | 587  | 2024-03-14 | 2026-12-07 |
| [cargo-hakari](https://github.com/guppy-rs/guppy/tree/main/tools/cargo-hakari) | Generates workspace-hack crates that unify dependency features/versions across a workspace, eliminating duplicate dependency builds and feature-divergence rebuilds. | —    | —          | —          |
| [cargo-unused-features](https://github.com/TimonPost/cargo-unused-features)    | Finds enabled-but-unused feature flags and prunes them, shrinking dependency code that must be compiled.                                                             | 299  | 2022-07-14 | 2025-02-02 |
| [cargo-features-manager](https://github.com/ToBinio/cargo-features-manager)    | TUI/CLI that enables, disables and prunes dependency features so Cargo compiles a smaller dependency graph.                                                          | 114  | 2023-04-24 | 2026-04-07 |

### 3. Faster linkers (15)

| Tool                                                                                                                          | What it does                                                                                                                                 | ★     | Created    | Last push             |
| ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ---------- | --------------------- |
| [mold](https://github.com/rui314/mold)                                                                                        | Very fast drop-in Unix linker (3.0 rewritten in Rust) that dramatically cuts Rust link times versus GNU ld and typically lld.                | 17801 | 2020-09-29 | 2026-12-05            |
| [Wild](https://github.com/wild-linker/wild)                                                                                   | Very fast ELF and WebAssembly linker written in Rust, designed around incremental linking and to outperform mold/lld.                        | 4157  | 2024-02-04 | 2026-12-08            |
| [zld](https://github.com/michaeleisel/zld)                                                                                    | Faster drop-in replacement for Apple's ld64 Mach-O linker, commonly wired into Cargo configs to cut macOS link times.                        | 1192  | 2020-01-29 | 2023-02-15 (archived) |
| [sold](https://github.com/bluewhalesystems/sold)                                                                              | Fast linker for ELF and Mach-O aimed at cutting link time in large C++/Rust builds and providing fast linking off-Linux.                     | 526   | 2022-11-18 | 2024-11-25 (archived) |
| [Bald](https://github.com/kevinheavey/bald)                                                                                   | Single drop-in linker for ELF, Mach-O, PE/COFF and Wasm with incremental linking, claiming to beat mold/ld/LLD/Wild.                         | 65    | 2026-10-09 | 2026-12-08            |
| [reld](https://github.com/forge-ci/reld)                                                                                      | Fork of Wild turned 'polylinker' adding Windows COFF and macOS Mach-O via lld bridges, with incremental linking as the core architecture.    | 25    | 2026-08-01 | 2026-12-07            |
| [uld](https://github.com/fzakaria/uld)                                                                                        | Minimal from-scratch linker written in Rust, an experimental new entrant in the fast-linker space alongside mold and Wild.                   | 21    | 2025-12-31 | 2026-03-19            |
| [qld](https://github.com/KarpelesLab/qld)                                                                                     | Fast parallel link editor in pure Rust, argv-compatible with GNU ld, gold, lld and mold (ELF/PE/Mach-O, LTO).                                | 1     | 2026-09-14 | 2026-10-06            |
| [Peony](https://github.com/coleleavitt/peony)                                                                                 | Incremental ELF linker with a resident daemon that relinks one-file changes in single-digit milliseconds and drops into rustc as the linker. | 1     | 2026-06-17 | 2026-08-23            |
| [peregrine](https://github.com/elcoosp/peregrine)                                                                             | Deterministic Mach-O linker for Apple arm64 with parallel passes, a resident daemon and clone-and-patch relinks of changed tiles.            | 1     | 2026-11-05 | 2026-12-07            |
| [hyprlnk](https://github.com/iglpm/hyprlnk)                                                                                   | Fast cross-platform linker drop-in compatible with link.exe, lld-link, Apple ld and GNU ld/mold, usable standalone by rustc.                 | 0     | 2026-10-07 | 2026-10-29            |
| [oxld](https://github.com/SARDONYX-sard/oxld)                                                                                 | Early link.exe-compatible PE/COFF linker written in Rust, including PDB generation and LLVM LTO support.                                     | 0     | 2026-12-03 | 2026-12-04            |
| [blinker](https://github.com/blasrodri/blinker)                                                                               | Resident incremental Mach-O linker for Rust on Apple Silicon that makes cargo's link step ~3.7x faster.                                      | 0     | 2026-07-30 | 2026-08-14            |
| [rust-lld as the default linker on x86_64-unknown-linux-gnu](https://blog.rust-lang.org/2025/09/01/rust-lld-on-1.90.0-stable) | Rust 1.90 made bundled rust-lld the default linker on x86_64-unknown-linux-gnu, cutting link times with no extra setup.                      | —     | —          | —                     |
| [Apple ld-prime](https://developer.apple.com/documentation/xcode-release-notes/xcode-15-release-notes)                        | Apple's new Mach-O linker shipped in Xcode 15, substantially faster than old ld64 for linking Rust binaries on macOS.                        | —     | —          | —                     |

### 4. Alternative codegen backends (8)

| Tool                                                                            | What it does                                                                                                                                     | ★    | Created    | Last push  |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ---- | ---------- | ---------- |
| [rustc_codegen_cranelift](https://github.com/rust-lang/rustc_codegen_cranelift) | Cranelift-based rustc backend (nightly component) that compiles debug builds much faster than LLVM at some runtime cost.                         | 2187 | 2018-06-22 | 2026-12-07 |
| [rustc_codegen_gcc](https://github.com/rust-lang/rustc_codegen_gcc)             | libgccjit AOT codegen backend for rustc, offering an alternative to LLVM for compile-time and target tradeoffs.                                  | 1195 | 2020-09-02 | 2026-12-07 |
| [TPDE / TPDE-LLVM](https://github.com/tpde2/tpde)                               | Fast baseline compiler back-end framework being prototyped as a rustc codegen option (an accepted Rust project goal) to beat LLVM compile speed. | 689  | 2025-05-30 | 2026-11-16 |
| [Forge](https://github.com/0xtlt/forge)                                         | Rust-only codegen backend intended as an LLVM replacement, starting with aarch64-apple-darwin, to cut codegen time.                              | 351  | 2026-11-14 | 2026-12-08 |
| [flint](https://github.com/Ataraxy-Labs/flint)                                  | Runs normal cargo commands with an LLVM-free codegen backend plus a machine-wide build store shared by every checkout.                           | 16   | 2026-12-07 | 2026-12-07 |
| [tachyon](https://github.com/hkmatsumoto/tachyon)                               | Experimental Rust compiler backend focused specifically on compilation speed rather than generated-code quality.                                 | 16   | 2022-09-05 | 2022-09-08 |
| [nanorust](https://github.com/nanocodexyz/nanorust)                             | Experimental rustc MIR-to-machine-code backend with its own content-addressed Cargo driver, aiming at deterministic fast builds.                 | 5    | 2026-12-05 | 2026-12-08 |
| [crabbit](https://github.com/montaglue/crabbit)                                 | LLVM-free rustc codegen backend in pure Rust (MIR to aarch64/NVPTX) aimed at fast debug compilation.                                             | 1    | 2026-07-22 | 2026-11-29 |

### 5. Compiler caches & cache servers (28)

| Tool                                                                      | What it does                                                                                                                                                      | ★    | Created    | Last push             |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | ---------- | --------------------- |
| [sccache](https://github.com/mozilla/sccache)                             | RUSTC_WRAPPER compiler cache reusing rustc/C/C++ outputs locally or from S3/GCS/Redis/Azure, including an sccache-dist distributed mode.                          | 8057 | 2016-04-26 | 2026-12-07            |
| [kache](https://github.com/kunobi-ninja/kache)                            | Zero-copy, content-addressed compiler cache for Rust/C/C++/CUDA that restores artifacts via reflinks across worktrees and CI, with S3/GCS/shared-FS/OCI remotes.  | 1868 | 2026-02-15 | 2026-12-07            |
| [mr-boxington](https://github.com/jdx/mr-boxington)                       | Build cache that reuses Cargo compiler outputs across worktrees and CI while keeping target directories within a disk budget.                                     | 914  | 2026-08-20 | 2026-12-08            |
| [cargo-rail](https://github.com/loadingalias/cargo-rail)                  | Rust monorepo engine that plans only affected work, restores verified compiler results and drives caching/release workflows.                                      | 233  | 2025-11-07 | 2026-10-16            |
| [cachepot](https://github.com/paritytech/cachepot)                        | Parity's sccache fork with extra fixes/hardening and cloud-backed remote caching for Rust builds.                                                                 | 174  | 2020-11-11 | 2023-02-28 (archived) |
| [hurry](https://github.com/attunehq/hurry)                                | YC-backed commercial drop-in `hurry cargo build` that reads Cargo's build plan and restores missing artifacts from a managed remote cache.                        | 55   | 2025-05-01 | 2026-01-23            |
| [Rust Elastic Build](https://github.com/RSI-Labs/Rust-Elastic-Build)      | Build system for AI-agent Rust workflows: incremental cache like sccache/Bazel plus active GC of orphaned dependency artifacts.                                   | 39   | 2026-12-03 | 2026-12-03            |
| [zccache](https://github.com/forge-ci/zccache)                            | Drop-in sccache/ccache replacement daemon with a compile journal and artifact store for fast Rust/C/C++ rebuilds.                                                 | 30   | 2026-03-08 | 2026-12-08            |
| [cargo-reapi](https://github.com/TamedTornado/cargo-reapi)                | RUSTC_WRAPPER shared compile cache for cross-worktree reuse with in-flight miss coalescing, implemented against the Remote Execution API.                         | 29   | 2026-07-18 | 2026-10-15            |
| [forklift](https://github.com/paritytech/forklift)                        | Parity's rustc-wrapper cache that decides hits from rustc arguments and runs Cargo through its own caching server.                                                | 27   | 2024-04-04 | 2026-11-14            |
| [mbx-cache](https://github.com/jdx/mr-boxington-cache)                    | Self-hostable remote build-cache server for mbx (and mise's task cache).                                                                                          | 23   | 2026-08-02 | 2026-12-07            |
| [soldr](https://github.com/forge-ci/soldr)                                | Makes installed Rust tools and build outputs appear instantly by pairing a tool cache (crgx) with the zccache compiler cache.                                     | 18   | 2026-04-13 | 2026-12-08            |
| [nanocompile](https://github.com/justrach/nanocompile)                    | Small Zig binary acting as a local compiler cache for Rust, Zig and Xcode builds, with Cloudflare R2 experiments.                                                 | 7    | 2026-10-09 | 2026-10-29            |
| [vcache](https://github.com/Unto-Labs/vcache)                             | Compilation cache for C/C++/Rust that rewrites absolute paths so hits survive moving between worktrees, CI runners and machines.                                  | 6    | 2026-08-14 | 2026-11-05            |
| [objfs](https://github.com/nnunley/objfs)                                 | Distributed build cache and remote-execution client for Rust over the Remote Execution API v2, intercepting rustc through Cargo's wrapper.                        | 6    | 2026-03-01 | 2026-03-21            |
| [trucker](https://github.com/alfredjeanlab/trucker)                       | RUSTC_WRAPPER that clones already-compiled crates into each worktree or clone, backed by a garbage-collected bounded store.                                       | 3    | 2026-11-21 | 2026-12-08            |
| [tinymold](https://github.com/tinyhumansai/tinymold)                      | Content-addressed compiler cache with a rustc-wrapper integration and a remote server speaking REAPI/Bazel/Turborepo cache protocols, built for agentic CI.       | 1    | 2026-10-14 | 2026-12-02            |
| [stow](https://github.com/water-rs/stow)                                  | Signed prebuilt-crate cache plus a local daemon/wrapper that drops cached dependencies straight into target/, and otherwise replaces sccache locally.             | 1    | 2026-02-22 | 2026-12-08            |
| [naspeed](https://github.com/dacsang97/naspeed)                           | Transparent RUSTC_WRAPPER that stores each compiled crate once per volume and clones it copy-on-write into every target dir, with a machine-wide rustc slot pool. | 1    | 2026-10-31 | 2026-12-05            |
| [sccache-wrapper](https://github.com/moriyoshi/sccache-wrapper)           | RUSTC_WRAPPER that normalizes absolute paths in rustc invocations so sccache hits across different git worktrees.                                                 | 1    | 2026-05-22 | 2026-05-23            |
| [distc](https://github.com/smriti-kumar/distributed-compiler-cache)       | Peer-to-peer distributed build cache for C, C++ and Rust storing compiled artifacts across local storage nodes.                                                   | 1    | 2026-05-21 | 2026-05-27            |
| [smeltr](https://github.com/specta-rs/smeltr)                             | Worktree-friendly Rust compiler cache so parallel checkouts and coding agents share compiled artifacts.                                                           | 0    | 2026-07-22 | 2026-11-18            |
| [DamasMus](https://github.com/excsn/damasmus)                             | Rust-native rustc cache and target-dir deduplicator that also caches proc-macros, build scripts and incremental compiles, with copy-on-write artifact clones.     | 0    | 2026-11-04 | 2026-12-07            |
| [cachette](https://github.com/mediavee/cachette)                          | Single-binary remote build cache server for Gradle and sccache, usable as a shared Rust compile cache.                                                            | 0    | 2026-11-06 | 2026-12-04            |
| [drc-rs](https://github.com/brmmm3/drc-rs)                                | Distributed Rust compilation cache sharing compiled artifacts across machines to cut rebuild time.                                                                | 0    | 2026-04-01 | 2026-04-01            |
| [Tuist Cargo cache](https://tuist.dev/blog/2026/11/13/rust-support)       | `tuist cargo build` caches eligible crate compilations, dependency builds and build-script runs locally and remotely, with build insights.                        | —    | —          | —                     |
| [depot cargo](https://depot.dev/changelog/2025-06-30-depot-cargo-command) | `depot cargo` drop-in replaces cargo and wires sccache to Depot's remote cache, with all normal cargo subcommands working.                                        | —    | —          | —                     |
| [Namespace remote cache](https://namespace.so/docs/integrations/sccache)  | Hosted remote cache with an sccache integration and short-lived credentials tailored for Rust CI runners.                                                         | —    | —          | —                     |

### 6. Worktree & target-dir sharing (16)

| Tool                                                                                            | What it does                                                                                                                                                     | ★   | Created    | Last push  |
| ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- | ---------- | ---------- |
| [timelord](https://github.com/bearcove/timelord)                                                | Preserves file mtimes across fresh CI checkouts by hashing contents and restoring unchanged timestamps, keeping Cargo incremental builds valid.                  | 40  | 2025-03-21 | 2025-03-22 |
| [cargo-hold](https://github.com/Ellipsis-Labs/cargo-hold)                                       | Uses content-based change detection and monotonic timestamps so Cargo's incremental state survives CI cache restores.                                            | 17  | 2025-07-03 | 2026-11-30 |
| [Warm](https://github.com/theblixguy/warm-worktrees)                                            | Wraps Cargo (also SwiftPM/Xcode/tsc) and reuses build output across git worktrees via a managed build checkout and file cloning.                                 | 10  | 2026-11-30 | 2026-12-07 |
| [epicenter](https://github.com/TheAnalist/epicenter)                                            | Shared Cargo dependency vault with separate per-job build dirs, aimed at CI and parallel agents so dependencies compile once per machine.                        | 6   | 2026-10-19 | 2026-12-02 |
| [ferry](https://github.com/patwrall/ferry)                                                      | Gives each agent worktree a private fork of one warm Cargo build instead of a cold target directory.                                                             | 5   | 2026-10-23 | 2026-12-05 |
| [cslim](https://github.com/aak1247/cslim)                                                       | Cargo wrapper that manages target dirs, reclaims idle ones and shares compatible artifacts across projects through versioned sccache namespaces.                 | 5   | 2026-10-19 | 2026-10-22 |
| [cargo-warm](https://github.com/amxv/cargo-warm)                                                | Safely forks Cargo build state so newly created git worktrees start with a warm build.                                                                           | 2   | 2026-08-29 | 2026-11-26 |
| [cargo-turbo](https://github.com/drmhse/cargo-turbo)                                            | Wrapper that restores cold/clean-checkout builds from previous recordings and gives rustc the cores the dependency graph leaves idle.                            | 1   | 2026-08-17 | 2026-09-06 |
| [cargo-sidestep](https://github.com/ScriptedAlchemy/cargo-sidestep)                             | Cargo wrapper that avoids target-directory lock contention by routing concurrent builds into isolated lanes.                                                     | 0   | 2026-03-08 | 2026-03-08 |
| [cargo-spore](https://github.com/chirayuoli/cargo-spore)                                        | Compresses an idle Rust build cache 59-98% and restores a warm build in seconds.                                                                                 | 0   | 2026-08-13 | 2026-08-13 |
| [cargo-pool](https://github.com/louisponet/cargo-pool)                                          | Shares warm cargo target directories between git worktrees so parallel worktrees don't each rebuild dependencies.                                                | 0   | 2026-10-16 | 2026-11-27 |
| [cargo-seed](https://github.com/samoylenkodmitry/cargo-seed)                                    | Starts new git worktrees with a cargo target copied from a seed and prunes unused output.                                                                        | 0   | 2026-10-26 | 2026-11-01 |
| [cargo-worktree-budget](https://github.com/goldenmonkeyrnd/cargo-worktree-budget)               | Keeps one warm Cargo build directory shared across Linux worktrees while keeping checkout-local binaries.                                                        | 0   | 2026-11-05 | 2026-11-05 |
| [cargo-slot](https://github.com/ntedvs/cargo-slot)                                              | Lets parallel git worktrees share incremental Rust build artifacts (`cargo slot build`).                                                                         | 0   | 2026-11-12 | 2026-12-07 |
| [Oxide](https://github.com/inflatable-cookie/oxide)                                             | Cargo wrapper keeping build output in one shared, size-limited pool so new checkouts and worktrees reuse compiled dependencies.                                  | 0   | 2026-10-09 | 2026-12-08 |
| [Cargo cross-workspace build cache](https://doc.rust-lang.org/cargo/reference/build-cache.html) | Cargo's build-dir/build-cache work (a 2026 project goal) separating shareable build output from target/ so artifacts are reused across workspaces and worktrees. | —   | —          | —          |

### 7. Cargo replacements & forks (13)

| Tool                                                    | What it does                                                                                                                                                                  | ★   | Created    | Last push  |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- | ---------- | ---------- |
| [huacnlee/cargo](https://github.com/huacnlee/cargo)     | Cargo fork where all worktrees and AI agents share one self-limiting build directory, avoiding clean rebuilds and unbounded target growth.                                    | 308 | 2026-10-28 | 2026-12-08 |
| [Cinder](https://github.com/CapSoftware/cinder)         | Cap's experimental Cargo-compatible dev accelerator with a warm compiler daemon; reuses validated build/check/test results and patches simple edits without a full rebuild.   | 101 | 2026-08-14 | 2026-08-16 |
| [corgi](https://github.com/ConradIrwin/corgi)           | Cargo-compatible, deterministic, sandboxed, content-addressed build tool with a machine-wide shared cache, feature unification and cached test runs.                          | 70  | 2026-08-18 | 2026-11-18 |
| [justrust](https://github.com/1jehuang/justrust)        | Hosted/remote Rust compile service optimized for coding agents, claiming ~3.4x telemetry-weighted speedup over stock Cargo.                                                   | 36  | 2026-10-07 | 2026-12-08 |
| [mitts](https://github.com/alex09x/mitts)               | Rust-first build system that plans the Cargo workspace itself, invokes rustc directly and stores dependency outputs in a machine-wide content-addressed cache.                | 7   | 2026-10-05 | 2026-12-08 |
| [QuickRust](https://github.com/machinefabric/quickrust) | Drop-in cargo replacement enabling line-tables-only debuginfo, parallel frontend, Wild when installed, a global artifact cache and early cutoff.                              | 5   | 2026-10-05 | 2026-12-02 |
| [fRust](https://github.com/Seggys116/frust)             | Thin accelerator over the existing toolchain: content-addressed unit store, central target dirs, queued build locks and a clean-build UI.                                     | 1   | 2026-10-30 | 2026-12-07 |
| [Oak Oil](https://github.com/oakoliver/oak-oil)         | Cargo-compatible executor that records Cargo's plan, restores unchanged units from a content-addressed store and produces byte-identical output.                              | 1   | 2026-10-06 | 2026-12-04 |
| [Tong](https://github.com/swarnimarun/tong)             | Experimental hermetic, Cargo-compatible monorepo build system that lowers every build step into explicit cacheable actions.                                                   | 1   | 2026-05-16 | 2026-10-31 |
| [Artificer](https://github.com/manaforged/artificer)    | Cargo shim that reuses compiled crates across every checkout, worktree and CI runner on a machine.                                                                            | 0   | 2026-09-29 | 2026-11-13 |
| [kiln](https://github.com/heicfast/kiln)                | Content-addressed Rust build system that drives your own rustc, stores compiled units in a shared artifact store, schedules on the critical path and keeps a resident daemon. | 0   | 2026-10-27 | 2026-10-27 |
| [Igel](https://github.com/iglpm/igel)                   | Cargo-compatible Rust build system/package manager persisting every compiled crate in a shared content-addressable store for worktrees, branches and CI agents.               | 0   | 2026-10-01 | 2026-10-25 |
| [vixen](https://vixen.rs/)                              | Experimental demand-driven build system with a build language, VFS and sandbox, born from frustration with building Rust code (by Amos Wenger/bearcove).                      | —   | —          | —          |

### 8. CI caching (11)

| Tool                                                                                      | What it does                                                                                                                            | ★    | Created    | Last push  |
| ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ---- | ---------- | ---------- |
| [cargo-chef](https://github.com/LukeMathWalker/cargo-chef)                                | Computes a dependency-only Docker layer so container builds cache and skip recompiling dependencies.                                    | 2763 | 2020-10-19 | 2026-08-12 |
| [rust-cache](https://github.com/Swatinem/rust-cache)                                      | GitHub Action implementing smart Cargo/rustc target, registry and git-dependency caching with rustc-version-aware keys for CI.          | 1988 | 2020-09-25 | 2026-12-07 |
| [cargo-wharf](https://github.com/denzp/cargo-wharf)                                       | Builds Rust in Docker with each crate compiled in its own cached layer, so dependency rebuilds are avoided.                             | 239  | 2018-10-30 | 2023-06-14 |
| [sccache-action](https://github.com/Mozilla-Actions/sccache-action)                       | GitHub Action that installs and configures sccache plus its remote cache backend for Rust CI jobs.                                      | 211  | 2023-01-09 | 2026-10-17 |
| [cargo-build-deps](https://github.com/nacardin/cargo-build-deps)                          | Cargo subcommand that builds only dependencies so Docker layers can cache them before your source changes.                              | 76   | 2018-02-09 | 2026-06-19 |
| [Leafwing-Studios/cargo-cache](https://github.com/Leafwing-Studios/cargo-cache)           | Caches Cargo build files so repeat builds and CI jobs restore compiled artifacts instead of rebuilding.                                 | 24   | 2023-01-14 | 2025-11-03 |
| [supergreen / cargo-green](https://github.com/fenollp/supergreen)                         | Cargo plugin and RUSTC_WRAPPER that forwards compiles to BuildKit builders and shares fine-grained cache entries via a Docker registry. | 23   | 2023-07-02 | 2026-12-07 |
| [Clipper cache](https://github.com/clipper-registry/cache/tree/main/rust)                 | GitHub Actions cache that mounts target/ as a volume and uses nightly -Zchecksum-freshness to make CI builds genuinely incremental.     | —    | —          | —          |
| [cargo-cache (raviqqe/cargo-cache) GitHub Action](https://github.com/raviqqe/cargo-cache) | GitHub Action that saves and restores Rust build caches in `target` and `~/.cargo`.                                                     | 0    | 2024-01-14 | 2026-12-08 |
| [BoringCache](https://boringcache.com/rust-build-cache)                                   | Hosted Rust build cache for Cargo and worktrees that reuses completed build artifacts locally and in CI.                                | —    | —          | —          |
| [WarpBuild](https://warpbuild.com/)                                                       | GitHub Actions runner service advertising ~2x faster builds with Rust incremental compilation and build caching across jobs.            | —    | —          | —          |

### 9. Hermetic build systems (31)

| Tool                                                                       | What it does                                                                                                                                                                      | ★    | Created    | Last push  |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | ---------- | ---------- |
| [Buck2](https://github.com/meta/buck2)                                     | Meta's fast hermetic multi-language build system with first-class Rust rules, a daemon, incremental graphs and REAPI remote execution.                                            | 4552 | 2022-01-21 | 2026-12-08 |
| [moon](https://github.com/moonrepo/moon)                                   | Bazel-inspired polyglot monorepo build system with a Rust toolchain and content-hash task caching / affected-only execution.                                                      | 4220 | 2021-10-23 | 2026-12-07 |
| [Pants](https://github.com/pantsbuild/pants)                               | Pants' experimental rust_package target brings Rust into its dependency graph with fine-grained invalidation, caching and remote execution.                                       | 3866 | 2012-12-17 | 2026-12-06 |
| [Please](https://github.com/thought-machine/please)                        | High-performance multi-language build system with hash-based caching and Rust support via its rust_rules.                                                                         | 2633 | 2016-02-02 | 2026-12-07 |
| [Attic](https://github.com/zhaofengli/attic)                               | Self-hostable Nix binary cache with global dedup, so Nix-built Rust derivations are fetched instead of rebuilt.                                                                   | 2185 | 2022-12-31 | 2026-11-25 |
| [NativeLink](https://github.com/TraceMachina/nativelink)                   | Open-source REAPI-compatible remote build cache and remote execution server used for Bazel/Buck2/Pants Rust builds.                                                               | 1664 | 2020-12-24 | 2026-12-08 |
| [crane](https://github.com/ipetkov/crane)                                  | Nix library for building Cargo projects with per-crate incremental artifact caching, so unchanged dependencies are never rebuilt.                                                 | 1517 | 2022-01-16 | 2026-12-04 |
| [naersk](https://github.com/nix-community/naersk)                          | Nix function that builds Rust projects without configuration or code generation, making Cargo builds sandbox-friendly and cacheable in Nix.                                       | 1023 | 2019-06-13 | 2026-11-24 |
| [bazel rules_rust](https://github.com/bazelbuild/rules_rust)               | Official Bazel rules for Rust: hermetic, fine-grained action caching, crate_universe dependency generation and remote execution at monorepo scale.                                | 858  | 2016-03-15 | 2026-12-07 |
| [BuildBuddy](https://github.com/buildbuddy-io/buildbuddy)                  | Open-source Bazel build-event viewer, result store and remote cache/RBE backend used to accelerate rules_rust builds.                                                             | 811  | 2020-02-14 | 2026-12-08 |
| [bazel-remote](https://github.com/buchgr/bazel-remote)                     | Standalone REAPI HTTP/gRPC remote build cache for Bazel and other remote-execution clients, caching Rust actions from rules_rust.                                                 | 794  | 2017-08-28 | 2026-11-11 |
| [buildfarm](https://github.com/buildfarm/buildfarm)                        | Open-source Bazel remote caching and remote execution service usable with rules_rust.                                                                                             | 782  | 2017-07-06 | 2026-12-07 |
| [crate2nix](https://github.com/nix-community/crate2nix)                    | Generates Nix expressions that build a Cargo project crate-by-crate, so unchanged crates come from the Nix binary cache instead of being rebuilt.                                 | 528  | 2019-03-24 | 2026-12-07 |
| [cargo2nix](https://github.com/cargo2nix/cargo2nix)                        | Generates granular Nix derivations per Rust crate so Nix's store/binary cache can reuse unchanged dependencies.                                                                   | 469  | 2019-05-13 | 2025-06-19 |
| [reindeer](https://github.com/facebookincubator/reindeer)                  | Imports crates from crates.io/git and generates Buck2 build rules so Rust dependencies benefit from Buck2's cache and remote execution.                                           | 279  | 2020-06-25 | 2026-12-07 |
| [nix-cargo-integration](https://github.com/yusdacra/nix-cargo-integration) | flake-parts/dream2nix module that builds Cargo projects with Nix and reuses cached artifacts.                                                                                     | 217  | 2021-04-10 | 2026-12-07 |
| [flakebox](https://github.com/rustshop/flakebox)                           | Nix + Cargo build integration that makes Rust builds reproducible and cacheable from a flake.                                                                                     | 149  | 2023-09-19 | 2026-12-04 |
| [Buildbarn](https://github.com/buildbarn/bb-deployments)                   | Scalable open-source Remote Execution API/CAS stack (bb-storage, bb-remote-execution, deployments) for remote Rust action caching and execution.                                  | 140  | 2019-02-16 | 2026-11-06 |
| [laze](https://github.com/kaspar030/laze)                                  | Declarative Ninja-based meta build system for large C/C++/Rust build matrices, designed for fast rebuilds.                                                                        | 87   | 2020-12-03 | 2026-09-10 |
| [tribuchet](https://github.com/Mic92/tribuchet)                            | RBE-style remote build execution for Nix external builders, distributing Nix-based Rust builds across machines.                                                                   | 63   | 2026-06-13 | 2026-12-06 |
| [bob](https://github.com/numtide/bob)                                      | Experimental fast incremental builds on Nix that replay buildRustCrate derivations outside the sandbox with a content-addressed artifact cache and rustc incremental compilation. | 17   | 2026-04-14 | 2026-12-07 |
| [Brokkr](https://github.com/jackthepunished/brokkr)                        | Self-hosted distributed build and compute grid written in Rust that is REAPI v2 compatible.                                                                                       | 14   | 2026-04-27 | 2026-10-28 |
| [rust-rules](https://github.com/becomeliminal/rust-rules)                  | Rust build and test rules for the Please build system, enabling Please's caching and parallel hermetic builds for Rust targets.                                                   | 9    | 2024-06-09 | 2026-10-31 |
| [bloomery](https://github.com/actionable-work/bloomery)                    | Pure-Nix orchestration for Rust workspaces that invokes rustc directly and caches every intermediate target independently.                                                        | 1    | 2026-09-26 | 2026-12-06 |
| [rules-rust](https://github.com/just-buildsystem/rules-rust)               | Rust rules for the just build system, adding cached, dependency-correct Rust library/binary/test builds.                                                                          | 1    | 2024-06-24 | 2026-01-03 |
| [rsconstruct](https://github.com/veltzer/rsconstruct)                      | Rust-based fast build system with its own content-addressed incremental execution.                                                                                                | 1    | 2025-12-19 | 2026-12-08 |
| [rmake](https://github.com/M5Devs/rmake)                                   | CMake-inspired, Ninja-backed Rust build system with a global artifact cache, pre-flight checks and native C/C++ interop.                                                          | 0    | 2026-12-04 | 2026-12-06 |
| [CloudBuild](https://github.com/HaasStefan/cloudbuild)                     | Cross-platform Rust build engine with deterministic manifests, kernel-observed pathsets, content-addressed action caching and provider-neutral remote storage.                    | 0    | 2026-12-06 | 2026-12-06 |
| [ninja-rs](https://github.com/Orphis/ninja-rs)                             | Ninja-compatible build executor written in Rust with Remote Execution API support for offloading build actions.                                                                   | 0    | 2026-10-20 | 2026-10-20 |
| [turbo-cache](https://github.com/tn819/turbo-cache)                        | Bazel CAS/remote-cache server written in Rust, built for stability and low overhead in CI.                                                                                        | 0    | 2023-09-28 | 2023-09-27 |
| [EngFlow](https://www.engflow.com)                                         | Commercial remote build execution and caching service for Bazel/Buck2-style builds, distributing and caching Rust actions.                                                        | —    | —          | —          |

### 10. Remote & distributed execution (16)

| Tool                                                                  | What it does                                                                                                                                         | ★   | Created    | Last push  |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | --- | ---------- | ---------- |
| [cargo-remote](https://github.com/sgeisler/cargo-remote)              | Cargo subcommand that ships a project to a remote SSH machine, builds there and copies artifacts back to reuse a warm remote target dir.             | 215 | 2018-01-04 | 2024-06-12 |
| [rch](https://github.com/Dicklesworthstone/remote_compilation_helper) | Hook-based helper that intercepts cargo/gcc builds from coding agents and transparently runs them on worker machines.                                | 72  | 2026-01-16 | 2026-12-08 |
| [OxideSwarm](https://github.com/DuongNAD/OxideSwarm)                  | Turns the Macs, Windows PCs and Linux boxes you own into an encrypted compute grid for builds, tests and coding agents.                              | 7   | 2026-09-19 | 2026-12-08 |
| [rcargo](https://github.com/igun997/rcargo)                           | Builds and tests Rust on remote sandboxes (Instabox, Daytona, any SSH host) with an MCP server for coding agents.                                    | 3   | 2026-11-14 | 2026-11-22 |
| [rbs](https://github.com/RhizoNymph/rust-build-server)                | Cargo PATH shim that ships build/test invocations to a remote box over SSH or to a local resource-aware job server.                                  | 3   | 2026-09-09 | 2026-11-25 |
| [cargo tesseract](https://github.com/tristanpoland/Cargo-Tesseract)   | Offloads Rust compilation to remote high-performance build servers to accelerate local development.                                                  | 2   | 2025-01-23 | 2025-01-31 |
| [cargo-distbuild](https://github.com/rinsane/cargo-distbuild)         | Distributed Rust compilation system with a content-addressable artifact store, worker pool and gRPC coordination.                                    | 1   | 2025-04-30 | 2025-12-03 |
| [cargo-plane](https://github.com/robinvandernoord/cargo-plane)        | Runs Cargo builds in the cloud on remote machines, keeping heavy Rust compilation off the local laptop.                                              | 1   | 2026-10-17 | 2026-11-27 |
| [crabfarm](https://github.com/rennerdo30/crabfarm)                    | Distributes rustc across a peer-to-peer farm of your own machines (mutual TLS, Windows/macOS/Linux).                                                 | 1   | 2026-11-18 | 2026-12-07 |
| [rustc-dist](https://github.com/estokes/rustc-dist)                   | rustc RUSTC_WRAPPER that distributes compile jobs across a cluster of machines using netidx, with latency-aware placement.                           | 0   | 2026-10-31 | 2026-11-09 |
| [Farhand](https://github.com/Rayrsn/farhand)                          | Zero-dependency remote build/test offloader that streams compiler logs and keeps persistent remote dependency caches.                                | 0   | 2026-09-11 | 2026-11-20 |
| [crunch](https://github.com/Vikk-17/crunch)                           | Drop-in cargo replacement that offloads Rust compilation to a remote server.                                                                         | 0   | 2025-10-06 | 2025-10-07 |
| [rargo](https://github.com/Clavigers/rargo2)                          | Remote cargo where build/check/test/run execute on a build server sharing one incremental cache.                                                     | 0   | 2026-11-23 | 2026-12-02 |
| [offshore](https://github.com/traumventures/offshore)                 | Runs cargo and other builds on autoscaled cloud machines (AWS/OCI) with warm caches, presented as local commands.                                    | 0   | 2026-11-13 | 2026-11-17 |
| [acola](https://github.com/soylent-io/acola)                          | Runs a Cargo build on a remote Unix host against the local source tree over FUSE, with remote-side caches.                                           | 0   | 2026-12-04 | 2026-12-07 |
| [cargo-rbe](https://github.com/ivucica/cargo-rbe)                     | Experimental Cargo-as-planner prototype that sends compilation actions through the Remote Build Execution API for distributed execution and caching. | 0   | 2026-11-15 | 2026-11-27 |

### 11. Compiler changes in rustc (10)

| Tool                                                                                                 | What it does                                                                                                                                                                | ★   | Created    | Last push  |
| ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- | ---------- | ---------- |
| [headstart](https://github.com/PowderworksCode/headstart)                                            | Experimental rustc patch that emits early metadata/.rmeta so dependent crates start type-checking before their dependencies finish.                                         | 198 | 2026-09-27 | 2026-10-20 |
| [ohm](https://github.com/astral-sh/ohm)                                                              | Experimental fork of the whole Rust toolchain (with a matching Cargo fork) built for fast, highly parallel local development.                                               | 36  | 2026-08-01 | 2026-12-05 |
| [cargo-slicer](https://github.com/yijunyu/cargo-slicer)                                              | RUSTC_WRAPPER that computes a cross-crate call graph and skips codegen for functions proven unreachable, plus critical-path scheduling.                                     | 15  | 2026-03-08 | 2026-06-21 |
| [cacher](https://github.com/cordx56/cacher)                                                          | Experimental faster Rust compiler that caches per-function type-checking results so small edits reuse unaffected analysis.                                                  | 10  | 2025-02-10 | 2025-05-25 |
| [rust-compile-speed-patches](https://github.com/OmarAfet/rust-compile-speed-patches)                 | Unmerged rustc/Cargo patches targeting very long source lines, huge functions, and skipping crates whose visible inputs did not change.                                     | 0   | 2026-11-10 | 2026-11-10 |
| [-Zcache-proc-macros](https://doc.rust-lang.org/unstable-book/compiler-flags/cache-proc-macros.html) | Unstable rustc flag caching derive proc-macro invocations through the incremental system.                                                                                   | —   | —          | —          |
| [Relink Don't Rebuild](https://goals.rust-lang.org/2026/relink-dont-rebuild.html)                    | Rust project goal/feature that hashes a crate's public API so dependents relink instead of recompiling when only internals changed.                                         | —   | —          | —          |
| [Polymorphization](https://goals.rust-lang.org/2026/polymorphization.html)                           | Rust Project Goal to generate one polymorphic version of generic functions instead of many monomorphizations, reducing codegen and link time.                               | —   | —          | —          |
| [Incremental Systems Rethought](https://goals.rust-lang.org/2026/incremental-system-rethought.html)  | 2026 Rust Project Goal to redesign rustc's incremental compilation system for better rebuild performance and robustness.                                                    | —   | —          | —          |
| [krabby](https://bal-e.org/speed/krabby/)                                                            | Compiler-performance research project proposing large-scale changes to rustc's internal interfaces (parallelism, batching, data layout) for significant compile-time gains. | —   | —          | —          |

### 12. New compilers & compiler daemons (4)

| Tool                                            | What it does                                                                                                                         | ★    | Created    | Last push  |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ---- | ---------- | ---------- |
| [blaze](https://github.com/indexable-inc/blaze) | Incremental Rust build system that bypasses the normal cargo/rustc pipeline and claims builds up to 92x faster.                      | 3193 | 2026-10-19 | 2026-12-08 |
| [Relax](https://github.com/makepad/relax)       | Experimental Rust JIT and live compiler that runs code straight from source without invoking rustc, for near-instant edit-run loops. | 722  | 2026-11-11 | 2026-12-02 |
| [rustd](https://github.com/DioxusLabs/rustd)    | Persistent Rust compiler daemon that keeps compilation state warm for much faster cargo builds.                                      | 255  | 2026-09-12 | 2026-11-03 |
| [hyprc](https://github.com/iglpm/hyprc)         | High-throughput Rust compiler for Igel's edit-compile-test loop that skips LLVM passes and borrow checking on the critical path.     | 0    | 2026-10-15 | 2026-10-25 |

### 13. Hot reloading & dynamic linking (19)

| Tool                                                                                                   | What it does                                                                                                                                                 | ★   | Created    | Last push             |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | --- | ---------- | --------------------- |
| [Subsecond (DioxusLabs) + ThinLink](https://github.com/DioxusLabs/dioxus/tree/main/packages/subsecond) | Dioxus runtime hotpatching engine that patches a running Rust binary with only changed functions, enabling sub-second edit-reload cycles (used by dx serve). | —   | —          | —                     |
| [hot-lib-reloader](https://github.com/rksm/hot-lib-reloader-rs)                                        | Reloads changed Rust code as a dylib inside a running app, giving near-instant feedback without restarts or full relinks.                                    | 763 | 2022-07-31 | 2025-08-11            |
| [Dexterous Developer](https://github.com/lee-orr/dexterous_developer)                                  | Modular hot-reload system for the Bevy game engine that rebuilds and reloads only changed code into a running app.                                           | 221 | 2023-08-17 | 2025-05-03 (archived) |
| [rubicon](https://github.com/bearcove/rubicon)                                                         | Dynamic-linking scheme for Rust cdylib crates that enables fast hot-reload iteration without full rebuilds.                                                  | 177 | 2024-07-12 | 2026-10-17            |
| [cargo-add-dynamic](https://github.com/rksm/cargo-add-dynamic)                                         | Cargo command that wraps selected dependencies as dylibs so incremental rebuilds only relink a small shared library.                                         | 104 | 2022-09-09 | 2022-10-02            |
| [cargo-hot](https://github.com/hecrj/cargo-hot)                                                        | `cargo run` with hot reloading built on Subsecond, from iced's author.                                                                                       | 88  | 2025-06-01 | 2026-09-25            |
| [hotcode](https://github.com/alordash/hotcode)                                                         | Library that adds #[hotreload] to functions and swaps rebuilt dylib code into a running Rust program.                                                        | 83  | 2025-07-06 | 2026-10-27            |
| [ipbp](https://github.com/jkelleyrtp/ipbp)                                                             | In-place binary patching library used for runtime Rust hot-reloading, avoiding rebuild-and-relaunch cycles.                                                  | 70  | 2024-05-29 | 2025-05-02 (archived) |
| [venus](https://github.com/ml-rust/venus)                                                              | Reactive Rust notebook over standard .rs files with process isolation and instant compilation via Cranelift.                                                 | 53  | 2025-12-31 | 2026-11-20            |
| [reloady](https://github.com/anirudhb/reloady)                                                         | Simple, performant hot-reloading library for Rust (nightly) that swaps code in a running process.                                                            | 23  | 2021-02-26 | 2021-09-03            |
| [cargo-dylib](https://github.com/TheAlgorythm/cargo-dylib)                                             | Cargo wrapper proof-of-concept that builds dependencies as dynamic libraries, making incremental relinking much faster.                                      | 2   | 2022-10-31 | 2023-09-21            |
| [chaud](https://github.com/TimNN/chaud)                                                                | Hot-reloading library for Cargo workspaces, designed to make live code reload easy on Unix.                                                                  | 1   | 2025-04-16 | 2025-05-24            |
| [hmr](https://github.com/raviqqe/hmr)                                                                  | Hot Module Reloading library for Rust that swaps changed code into a running program.                                                                        | 1   | 2024-12-15 | 2026-11-30            |
| [libhotpatch](https://github.com/Dasaav-dsv/libhotpatch)                                               | Live code reloading and hot-patching for Rust shared libraries (.so/.dll) to avoid restarts during iteration.                                                | 1   | 2025-11-19 | 2026-03-11            |
| [reknot](https://github.com/exveria1015/reknot)                                                        | Message-oriented Rust hot-reload framework keeping host-owned state, connections and typed handlers while swapping a logic crate after rebuilds.             | 0   | 2026-01-26 | 2026-12-08            |
| [ruwrite](https://github.com/yo-le-zz/ruwrite)                                                         | Inspects and rewrites compiled Rust executables, including hot-patching functions and constants in a running process.                                        | 0   | 2026-11-26 | 2026-12-07            |
| [gpui-hot-reload](https://github.com/Graham-04/gpui-hot-reload)                                        | Native Rust hot reload for GPUI apps with a memory budget and state checkpoints.                                                                             | 0   | 2026-11-27 | 2026-11-27            |
| [cargo-refresh](https://github.com/berezovyy/cargo-refresh)                                            | Hot-reload tool that patches edited Rust code into an already-running process, preserving state and connections.                                             | 0   | 2026-10-26 | 2026-11-15            |
| [bevy dynamic_linking / bevy_dylib](https://bevy.org/learn/quick-start/getting-started/setup/)         | Builds Bevy (and its deps) as a dynamic library so iterative rebuilds relink instead of recompiling the engine statically.                                   | —   | —          | —                     |

### 14. Everything else (14)

| Tool                                                                            | What it does                                                                                                                                                                    | ★    | Created    | Last push  |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | ---------- | ---------- |
| [bacon](https://github.com/Canop/bacon)                                         | Background `cargo check`/test runner that recompiles on save and surfaces errors immediately, shortening the edit loop.                                                         | 3486 | 2020-10-29 | 2026-12-06 |
| [watt](https://github.com/dtolnay/watt)                                         | Runs procedural macros as precompiled WebAssembly instead of compiling and executing them as native crates, cutting proc-macro build cost.                                      | 1544 | 2019-10-13 | 2026-07-19 |
| [cargo-leptos](https://github.com/leptos-rs/cargo-leptos)                       | Leptos build tool with hot reloading and incremental rebuilds aimed at faster web-development iteration.                                                                        | 554  | 2022-11-07 | 2026-11-30 |
| [Firebuild](https://github.com/firebuild/firebuild)                             | Automatic build accelerator that intercepts libc/syscalls and replays deterministic commands; v0.8 added jobserver-aware Cargo/Rust support.                                    | 151  | 2019-11-10 | 2026-10-22 |
| [fasterthanlime/cargo-wrapper](https://github.com/fasterthanlime/cargo-wrapper) | Small Cargo wrapper that rejects -p/--package, a flag combination that pessimizes Cargo's build cache and forces extra rebuilds.                                                | 4    | 2026-05-25 | 2026-05-25 |
| [cargo-shepherd](https://github.com/aeiouofficial/rust_cargo_shepherd)          | Background daemon that coordinates every Cargo build open on a machine so parallel projects do not fight over CPU and locks.                                                    | 4    | 2026-05-03 | 2026-09-19 |
| [wolfrs](https://github.com/Ahaduzzamankhan/wolfrs)                             | Alpha Cargo-compatible package manager/toolchain whose WolfPilot adaptive build orchestrator aims to speed Rust builds.                                                         | 1    | 2026-12-03 | 2026-12-07 |
| [jato](https://github.com/benmyles/jato)                                        | Cargo replacement that restores whole builds from a maintenance-free machine-wide cache across worktrees/branches, plus a parallel test runner and shared rust-analyzer daemon. | 1    | 2026-11-24 | 2026-12-07 |
| [cargoless](https://github.com/IggyGG/cargoless)                                | Repo-scoped dev-loop daemon keeping a warm rust-analyzer, content-addressing build inputs and skipping rebuilds when source state is unchanged.                                 | 0    | 2026-05-17 | 2026-09-11 |
| [Tamp.Cargo](https://github.com/tamp-build/tamp-cargo)                          | Cargo CLI build driver in the Tamp ecosystem that front-ends Rust toolchain builds for caching and orchestration.                                                               | 0    | 2026-05-13 | 2026-11-21 |
| [hyperc](https://github.com/RJ-Flash-Org/hyperc)                                | Early-stage 'Hyper Compiler' daemon for Rust combining a persistent daemon, cache and build prewarming.                                                                         | 0    | 2025-09-27 | 2025-09-27 |
| [rust-rtpc](https://github.com/LoopyLuci/rust-rtpc)                             | Persistent query-driven Rust pre-compiler daemon with a transactional VFS and sub-100ms incremental checking for agent/editor loops.                                            | 0    | 2026-10-30 | 2026-10-30 |
| [cargo-for-rust-rover](https://github.com/stepancheg/cargo-for-rust-rover)      | Cargo/rustc wrapper restricting workspace-wide check/build/clippy to configured package prefixes, cutting IDE feedback time.                                                    | 0    | 2026-06-27 | 2026-08-02 |
| [rust-linker-concurrency](https://github.com/jschwe/rust-linker-concurrency)    | Wrapper that limits how many rustc linker invocations run at once, avoiding memory thrash and slow/failed parallel links.                                                       | 0    | 2026-05-04 | 2026-05-04 |
