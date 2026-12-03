# MVP validation · 2026-09-23

Environment: macOS, Node 24.3.0, installed Codex CLI 0.155.1.

| Check | Result | Boundary |
|---|---|---|
| TypeScript strict build/typecheck | Passed | Compile-time checks |
| `npm test` | 37 tests passed | Local fixtures; no real evaluator/model inference |
| `npm run test:codex` | Passed | Installed Codex with temporary HOME, fake credentials, local Jev and Responses servers |
| Dashboard | Inspected in Codex browser | Four comparison rows, missing-data rendering, private fragment removed from URL, mode change reflected by server |

The Codex smoke check observed one evaluator request containing typed `tool` and `effort` questions, followed by one model request retaining `gpt-6-astra` with effort changed from `high` to `low`. Codex received and displayed the fixture SSE response. Its original TUI header still displayed `high`: this MVP changes the HTTP request, not Codex's internal turn settings. The actual request declared tools through `additional_tools`.

This check exposed a real CLI integration problem: provider `-c` overrides placed before `exec` were lost when `exec` received its own `-c` flags. The wrapper now places its overrides within the active command. The smoke check and argument-order regression protect this path. The initial failed check used only a fabricated key but attempted the default OpenAI endpoint; the committed check also pins default API/ChatGPT base URLs to the local fixture server.

Fixture coverage includes independent confidence combinations, error/timeout fail-open, tool constraints, missing tools, opaque history, namespace handling, closed-set argument checks, credential passthrough, gzip original-body replay after rejection, incremental SSE usage, stream cancellation, redirect refusal, private control endpoints, daemon lifecycle and unchanged normal Codex configuration.

Not established: real TypeSafe/OpenRouter/Vercel acceptance, real ChatGPT subscription acceptance, cost reduction, task quality, long-session compaction behavior, or native Ares cache preservation. No production credentials were used for validation. The temporary dashboard server and test daemons were stopped after checks.

## Provider support validation · 2026-10-06

`npm run typecheck`, all 40 tests in `npm test`, and `npm run test:codex` passed. The Codex smoke check used the default OpenRouter selection with temporary state, fake credentials and local servers, and observed one Jev decision followed by a completed response with effort changed from high to low.

Provider fixtures cover OpenRouter, Vercel AI Gateway and TypeSafe: endpoints, default models, authentication, provider-specific request fields, and a single evaluation request. Configuration checks cover the OpenRouter default, all three keys configured together, explicit selection of each provider's own key, missing keys without fallback, and the parsed example environment. The CLI check verifies that all three evaluator keys are removed from the launched Codex process environment.

The setup example defaults to OpenRouter. Provider selection follows [Astra-Ares's configuration](https://github.com/miuuyy/Astra-Ares/blob/main/docs/configuration.md): select OpenRouter, Vercel or TypeSafe explicitly, with no automatic switching based on available keys or failures. English, Korean, Japanese and Simplified Chinese guides contain equivalent provider settings. API contracts were checked against the official provider documentation linked in the README. No live evaluator calls were made; real provider acceptance and routing quality remain unverified by these checks.

## Platform validation · 2026-10-06

On macOS arm64 (Apple Silicon), Node 24.3.0 passed `npm run typecheck`, all 48 tests in `npm test`, and `npm run test:codex`. The lifecycle test launches a non-executable JavaScript fixture in a path containing spaces and preserves Korean text, quotes and shell metacharacters in its arguments. The installed Codex smoke check uses temporary state and local fake providers; no paid model request is made.

Platform unit tests cover Windows native executables and standard global/local npm shims, JavaScript entry points, OS-specific browser commands, and private-file creation. Windows permissions are applied to an empty file before the token is written, using the current user's SID; simulated permission failures remove the empty file. The native Windows lifecycle test additionally checks the resulting DACL and case-insensitive evaluator-key removal.

[CI](../.github/workflows/ci.yml) is configured for Ubuntu 24.04 x64, macOS 15 arm64 and Windows Server 2022 x64, with Node 22.15.0 and 24. It runs dependency installation, type checking and the fixture suite on pushes and pull requests. At the time of local validation, CI results were pending. Actual Linux/Windows execution, Windows npm installation integration, and desktop browser/terminal interaction remain unverified by these local checks. The optional installed-Codex smoke test is separate from CI's fake-Codex lifecycle test.

## CLI configuration validation · 2026-10-06

On macOS arm64, type checking, all 51 fixture tests, and the installed-Codex smoke check passed. New subprocess tests cover `configure` / `configuration`, provider-specific credential storage, replacement without losing other keys, loading from another working directory, environment precedence, blank credential placeholders, unchanged project `.env`, sanitized errors, and keeping saved keys out of the Codex child environment. A running daemon keeps its current configuration until restarted; local fake evaluator requests verify the credentials actually selected before and after restart.

Manual pseudo-terminal checks confirmed hidden key entry, retaining an existing key with Enter, and cancellation with Ctrl-C or EOF. Cancellation leaves the previous saved configuration intact. A package built with `npm pack` was installed into a temporary global prefix offline; at that revision, both `llm-metis` and the then-exported `jev-codex` alias launched successfully, and the package contained the compiled CLI and dashboard asset. The current CLI is named `metis-codex`, with `llm-metis` as an alias. No npm registry publication or real provider authentication was performed. Native Windows/Linux configuration prompts and installation remain subject to platform validation.

## Metis naming and migration validation · 2026-10-06

On macOS arm64, type checking, all 55 fixture tests, and the installed-Codex smoke check passed after the naming changes. A fresh packed installation exported `metis-codex` and the `llm-metis` alias, with no `jev-codex` or unsupported `metis-claude` command. CLI help and configuration help ran from the installed package. No registry publication or live provider call was made.

Regression checks cover `METIS_*` settings with legacy `JEV_*` fallback, explicit canonical precedence including blank values, Windows environment casing, the `metis` Codex provider, and private Metis headers. Both current and legacy private header prefixes are stripped before upstream forwarding. Migration fixtures exercise authenticated discovery of old gateways in explicit and default state directories, matching-port isolation, refusal to launch new sessions through an old gateway, and stopping only the selected daemon when old and new instances coexist. Jev model IDs, evaluator types, metrics, and diagnostics retain their engine-specific names.

## Desktop targets and Windows CI repair · 2026-10-06

The intended user platforms are Linux PCs, Apple Silicon Macs, and native Windows 10/11 x64 PCs. GitHub's `windows-2022` runner is a Windows Server test environment, not a requirement for users.

[CI run 37400431007](https://github.com/gaeng2y/llm-metis/actions/runs/37400431007), at commit `f4631f0`, passed all six jobs: Ubuntu 24.04 x64, macOS 15 arm64, and Windows Server 2022 x64, each with Node 22.15.0 and 24. Every job passed installation, type checking, and all 55 fixture tests.

Windows verification exposed two issues: the ACL probe inherited incompatible PowerShell module paths, and disabling permission inheritance left existing explicit grants in place. The probe now isolates Windows PowerShell's module path and fails immediately on inspection errors. Private-file creation replaces the DACL with a protected current-user-only rule before writing data. The native lifecycle test verifies the exact resulting permissions and uses a path containing Korean text, spaces, an apostrophe, and an ampersand.

These CI results establish automated Linux/macOS/Windows behavior. Installation, interactive key entry, browser opening, and installed Codex integration on Windows 10/11 still require separate desktop validation. No live provider credentials or paid inference were used.

## Interactive Codex and Claude launchers · 2026-10-06

On macOS arm64, type checking and all 71 fixture tests passed. Bare `metis-codex` and `metis-claude` preserve the working directory, interactive arguments, authentication, and terminal streams. A separate pseudo-terminal check confirmed that stdin, stdout, and stderr remain TTYs for both registered commands. `npm link` registered both launchers locally.

Both `npm run test:codex` and `npm run test:claude` passed against installed clients with isolated configuration, fabricated credentials, and local evaluator/model servers. Each observed one Jev call, a high-to-low effort change, and a completed SSE response. The Claude smoke check uses `--bare` to avoid user hooks, keychain reads, and background setup; these checks do not establish live subscription acceptance or provider compatibility.

Messages fixtures cover separate upstream routing, unchanged model authentication and beta headers, conservative thinking/tool constraints, exact original-byte retries, streaming errors and completion, cache usage, and token-count passthrough. CLI fixtures verify private temporary settings and cleanup, preserved explicit settings and custom headers, cloud-backend rejection, and refusal to launch through an older daemon. Claude's local credential is tied to its loopback URL and is removed before upstream forwarding; URL authentication cannot access management endpoints.

The new Claude integration has not yet run on native Windows/Linux CI. Managed routing policies, real Windows 10/11 desktop interaction, and live model quality/cost remain separate validation work.

## Operational observations (2026-10-15)

For [issue #3](https://github.com/gaeng2y/llm-metis/issues/3), type checking and all 90 fixture tests passed locally on macOS arm64. New authenticated status checks distinguish credential presence, no evaluations, successful unchanged decisions, applied tool/effort decisions, and rejected rewrites. Provider authentication, rate limiting, transport errors, malformed responses, timeouts, cancellation, and local context limits are reported without retaining private error details. Independent valid decisions still apply when the other answer is invalid.

Regression checks cover CLI status output, out-of-order model completion, the 2,000-request observation window, and fresh-gateway reset behavior. Reading status makes no evaluator request. The dashboard was inspected in the in-app browser against temporary local fake providers: one successful evaluation followed by a rate-limit failure displayed the latest failure, 1/2 successful attempts, separate tool/effort application rates, and passthrough categories. The temporary server and browser tab were closed after inspection.

Observations describe retained, finished generation requests and final routing after fallback; they do not prove upstream completion, live provider health, task quality, or savings. This validation used no paid inference. Installed-client smoke tests and native Windows/Linux execution were not rerun for this change; complete usage accounting remains tracked separately in #2, and the #5 experiment remains on hold.

## Reported usage accounting (2026-10-16)

For [issue #2](https://github.com/gaeng2y/llm-metis/issues/2), `npm run typecheck` and all 116 tests in `npm test` passed locally on macOS. Focused regressions cover rejected-rewrite and original-attempt usage without double counting, bounded error-body observation, Anthropic ordinary/cache-read/cache-write lifetime breakdowns, Responses cache/reasoning subsets, compaction, missing/invalid usage, and evaluator failures and cancellation. Existing exact compressed-byte fallback, incremental SSE forwarding, authentication, and cancellation checks still pass.

Task tests cover start-before-spawn negotiation, registration failure and older gateways, in-flight requests at wrapper exit, mixed routing modes, missing lifecycle evidence, and request/lifecycle eviction. Independent review caught and fixed two accounting errors: empty unknown histories must not create a zero total, and authoritative final Responses usage must replace stale intermediate breakdowns. Regression tests cover both. Dashboard renderer tests exercise partial/unknown component totals, per-field coverage, failed-run overhead, mixed/unknown exclusions, legacy snapshots, and JSON export.

Both installed-client smoke scripts (`node test/codex-smoke.mjs` and `node test/claude-smoke.mjs`, after the build) passed with isolated temporary configuration, fabricated credentials, and local servers. Each observed one Jev call, high-to-low effort, and completed SSE. No paid inference or real provider billing reconciliation was performed. Actual browser inspection was unavailable because this environment exposed no browser; renderer tests do not establish visual layout. Native Windows/Linux execution and remote CI were not rerun.

The [accounting guide](usage-accounting.md) describes the export format and remaining observation limits for the [#1 experiment](https://github.com/gaeng2y/llm-metis/issues/1). That live experiment and its savings report have not been run, and the #5 experiment remains on hold.

## Jev 1.14 comparison (2026-10-31)

The [Jev 1.14 validation report](jev-1.14-validation.md) records a live OpenRouter comparison using ten fixed English/Korean cases, three repeats per version, and the unchanged 2s/0.85 controls. All 60 final-run evaluations met the authored routing expectations, with no errors or timeouts. Reported evaluator cost and input usage were identical; the report distinguishes these results from end-to-end task quality, confidence calibration, cache accounting, and total task cost. Defaults remain unchanged while those gates and live TypeSafe/Vercel compatibility remain unverified.

Local type checking, all 122 fixture tests, and installed Codex/Claude smoke checks passed. Verification also exposed and fixed an existing pre-aborted response-body race on Node 24.18.1. The comparison is opt-in and never performs live calls through `npm test`.

## Installed-client session continuity · 2026-11-29

On macOS arm64 with Node 24.18.1, type checking and all 131 fixture tests passed. `npm run test:codex` and `npm run test:claude` completed the file-read, compaction, and session-resume scenarios with routing off and on. Both commands use isolated temporary workspaces, fabricated credentials, and loopback evaluator and model servers. The checks correlate each tool result with its original call and confirm completed responses and gateway task IDs across processes. See [issue #4](https://github.com/gaeng2y/llm-metis/issues/4).

- Codex CLI 0.172.0 used `gpt-6-astra` and Responses with remote compaction v2 enabled for the Metis provider. The evaluator selected `functions.exec` to read the fixture and reduced effort on the first two requests when routing was enabled. Synthetic usage above the configured limit triggered compaction on `exec resume`. The resumed request carried the original encrypted summary and the new prompt. Compaction and the opaque continuation both bypassed Jev, and the trigger was counted as model compaction usage. [Codex 0.172.0 compaction tests](https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/core/tests/suite/compact_remote.rs)
- Claude Code 2.1.332 used `claude-sonnet-4-6` and Messages in `--bare -p` mode with `Read` available. Adaptive thinking prevented forcing Jev's selected tool while effort routing still applied. A second process ran `/compact` against the saved session, and a third resumed it with the compacted text summary and a new prompt. The wrapper cleaned each temporary settings file after exit.

Gateway fixtures also verify byte-for-byte forwarding of `/responses/compact` and Messages requests with an opaque `compaction` block. These two shapes were exercised at the protocol level. The installed-client runs covered Responses compaction v2 and Claude's local text summarization on macOS.

## Claude backend settings at launch · 2026-12-02

Metis follows the [Claude Code v2.1.211+ local settings rules](https://code.claude.com/docs/en/settings#where-claude-code-keeps-the-local-file-in-a-git-repository) when checking Bedrock, Vertex, and Foundry flags. On macOS and Linux, it reads local settings in the launch directory first, then applies the main checkout's local settings when Git identifies an eligible checkout. The shared project settings file stays relative to the launch directory. Windows, a home-directory repository, a checkout with foreign ownership, and a launch outside Git use the launch-directory file. Repository discovery requires Git on PATH. Explicit settings apply last, and excluding the local source skips both local files.

On macOS arm64 with Node 24.3.0, an isolated CLI fixture reproduced the original false acceptance, then verified refusal before client launch in a subdirectory and a linked worktree. The fixture also checks source exclusion, explicit and inherited values, conflicts between the two local files, a home-directory repository, and a foreign-owned directory target. It uses a fake client and a loopback gateway. The Windows branch of the fixture covers launch-directory lookup.
