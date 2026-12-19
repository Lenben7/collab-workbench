# collab-workbench

> [简体中文](README.md) | English

> **Claude** plans and decides, **DSH** implements, **Codex** reviews — all coordinated through
> **files on disk**, plus a local visual console. Design → implement → review → decide, with
> every step recorded.

This repository is a **Claude Code skill** and a complete distribution of the workbench:

- `SKILL.md` + `scripts/setup.mjs` — let Claude install, migrate, and diagnose the workbench
- `assets/workbench/` — the workbench itself (hub scheduler + studio UI + protocol docs)
- `assets/jobs/20261201-sample-hello/` — a small, readable sample job
- `assets/example/hello.mjs` — the sample job's deliverable

The workbench is plain Node.js files and scripts. **No npm dependencies, no build step.**

![Workbench](docs/screenshot-board.png)

---

## What problem does it solve?

When multiple AIs collaborate, the hard part is not capability — it is **handoff**: who owns
what, how far along it is, who is next, and why a decision was made. collab-workbench records
all of it in a few files under `jobs/<id>/`:

| File | Written by | Contents |
|---|---|---|
| `00-spec.md` | Claude (orchestrator) | Goal, background & constraints, deliverables, acceptance criteria, out of scope, open questions |
| `10-impl.md` | DSH (implementer) | Absolute paths changed, how to verify, unfinished items and doubts |
| `20-review.md` | Codex (reviewer) | First line `判定:PASS` or `判定:FAIL`, per-criterion verdicts, issue list |
| `90-decision.md` | Claude / human | Accept / revise / reject + rationale |
| `status.json` | Current owner | State machine, owner, update time, attempt count |

> The literal Chinese marker `判定` ("verdict") in `20-review.md` is parsed by the scripts.
> Keep it exactly as shown.

State machine:

```
draft → ready → impl → review → reviewed → accepted
                    ↑                │
                    └──── revise ────┘
```

**Ground rules**: each role writes only its own files. A handoff must be self-contained —
the other party cannot see your chat history, so goals, constraints, absolute paths, and
verification steps must live in the files. Never put secrets in the repository.

See [`assets/workbench/AGENTS.md`](assets/workbench/AGENTS.md) for the full protocol.

---

## Repository layout

```
collab-workbench/
├── SKILL.md                   Claude Code skill entry point
├── README.md                  Chinese README
├── README.en.md               This file
├── LICENSE                    MIT license
├── config.example.json        Example skill config
├── scripts/
│   └── setup.mjs              install / export / sync / doctor / configure
└── assets/
    ├── workbench/             Full workbench code (copied to the target directory on install)
    │   ├── AGENTS.md          Three-party collaboration protocol
    │   ├── README.md          Workbench usage guide
    │   ├── SECURITY.md        Sandbox, permissions, and secret handling
    │   ├── CLAUDE.md          Claude Code entry point
    │   └── bin/
    │       ├── hub.mjs        Scheduler: create jobs, call DSH / Codex / headless Claude
    │       ├── studio.mjs     Local UI server (127.0.0.1)
    │       ├── ui.html        The UI itself
    │       ├── board.mjs      Board generator
    │       ├── hub.cmd        CLI launcher
    │       └── studio.cmd     Double-click launcher for the UI
    ├── example/
    │   └── hello.mjs          Deliverable of the sample job
    └── jobs/
        └── 20261201-sample-hello/   Sample job (spec/impl/review/decision/status)
```

---

## Quick start

### Requirements

- **Node.js 18+** (no `npm install` required)
- Optional: [DSH / DeepSeek Harness](https://www.deepseek.com/) for automatic implementation,
  [Codex CLI](https://github.com/openai/codex) for automatic review, and Claude Code for
  automatic decisions
- Without DSH / Codex you can still create jobs, browse records, and decide manually

### Option A — as a Claude Code skill (recommended)

1. Clone this repository into your Claude Code skills directory:

   ```bash
   git clone https://github.com/Lenben7/collab-workbench.git ~/.claude/skills/collab-workbench
   ```

   On Windows this is `%USERPROFILE%\.claude\skills\collab-workbench`.

2. Restart Claude Code, then type `/collab-workbench` (or simply ask it to install the
   workbench into a directory).

3. Follow the prompts:

   ```bash
   node scripts/setup.mjs install --root "C:\AI_Project\collab" --with-jobs
   setx DEEPSEEK_API_KEY "sk-..."          # set it yourself; never send it to an AI
   node scripts/setup.mjs doctor
   ```

4. Double-click `<root>\bin\studio.cmd` to open the UI.

### Option B — manual install

Copy `assets/workbench/` into any directory (for example `C:\AI_Project\collab`) and
double-click `bin\studio.cmd`. Command-line usage:

```bash
cd C:\AI_Project\collab
node bin/hub.mjs check
```

`assets/example/hello.mjs` can be run from anywhere to confirm that Node is working.

---

## Tests

Node 18+ ships a test runner; no npm install needed:

```bash
node --test tests/hub.test.mjs
```

It covers the handoff protocol and scheduling in `hub.mjs`: job creation and id rules, state transitions,
fuzzy id matching, the decision rule (accepting a FAIL review requires a reason), and
`list` / `show` output, plus v0.2 config validation (`roles` / `workflows`), `hub run` flow execution
with a mock executor, `hub set` transition checks and `--force`, per-job file locks, and
line-anchored verdict parsing. CI runs the same suite on Linux and Windows × Node 18/20/22.

---

## Using the workbench

### Visual console

`bin\studio.cmd` starts a server on a random local port and opens a browser with a one-time
access token:

![Job drawer: spec / impl / review / decision / history](docs/screenshot-drawer.png)

- **New workspace**: pick a directory → register collaboration docs → optionally create the first job
- **Add job**: attach a job to an existing workspace with a complete spec (background,
  deliverables, acceptance criteria, out of scope, open questions)
- **One-click run**: DSH implements → Codex reviews; logs stream live and the result shows PASS / FAIL
- **Run a flow**: pick a named flow (built-in `design` / `auto` / `full` / `implement` / `review` / `judge`, or
  any custom flow in the config), or type a comma-separated stage list
- **Roles & flows**: the toolbar **Roles & flows** dialog edits which agent (claude / dsh / codex) fills each
  role and the named workflows; saving writes `workbench.config.json` and takes effect on the next run
- **Decision**: decide manually or hand it to the configured judge (default: headless Claude); the rationale is written to `90-decision.md`
- **Job drawer**: browse spec / impl / review / decision files, plus a **History** tab to inspect every
  per-stage snapshot (`jobs/<id>/history/...`) and copy it
- **Bilingual UI**: a `中文 / EN` switch sits at the top-right; the choice is remembered, or append `&lang=en` (or `zh`, after `?t=...`) to the URL to force a language for that visit. Interface chrome, state labels, buttons, dialogs, toasts and known server progress messages switch; job titles, documents, logs and AI output stay in their original language
- **Archive**: moves the job to `jobs/_archive`; nothing is deleted

Refreshing or closing the browser page **does not interrupt a running job**: the server keeps
working in the background and writes the status back to disk. To really stop it, close the
black console window.

### Command line

```bash
node bin/hub.mjs check                 # environment self-check
node bin/hub.mjs list                  # all jobs and their states
node bin/hub.mjs show <id>             # show every file of a job
node bin/hub.mjs new <slug> "title" --project "D:\project" [--add-dir "D:\other-dir"]
node bin/hub.mjs prompt <id> implementer  # generate a prompt for a role (implementer/reviewer/judge/planner)
node bin/hub.mjs run <id> --flow auto    # implement→review (built-in flows: design/auto/full/implement/review/judge)
node bin/hub.mjs run <id> --flow implement,review  # or a temporary comma-separated stage list
node bin/hub.mjs history <id>           # list per-stage snapshots
node bin/hub.mjs dsh <id>               # implement stage (executor = roles.implementer, default DSH)
node bin/hub.mjs review <id>            # review stage (executor = roles.reviewer, default Codex)
node bin/hub.mjs judge <id>             # judge stage (executor = roles.judge, default Claude)
node bin/hub.mjs decide <id> accept|revise|reject [--reason "..."]
node bin/hub.mjs set <id> <state> --owner dsh [--force]
```

---

## Configuration

The workbench reads `<workbench root>/workbench.config.json` at startup:

```json
{
  "apiKeyEnv": "DEEPSEEK_API_KEY",
  "dshRoot": "D:\\Tools\\DSH",
  "dshExe": "",
  "dshCliJs": "",
  "codexExe": "",
  "claudeExe": "",
  "roles": { "planner": "claude", "implementer": "dsh", "reviewer": "codex", "judge": "claude" },
  "workflows": { "design": ["design"], "auto": ["implement", "review"], "full": ["implement", "review", "judge"] }
}
```

| Field | Purpose |
|---|---|
| `apiKeyEnv` | Environment variable that holds the API key; defaults to `DEEPSEEK_API_KEY` |
| `dshRoot` | DSH installation directory; defaults to `C:\DSH` |
| `dshExe` | Path to `DeepSeek Harness.exe`; takes precedence over `dshRoot` |
| `dshCliJs` | DSH `cli.js`; usually not needed |
| `codexExe` | Path to `codex.exe`; when empty, the installer and PATH are scanned |
| `claudeExe` | Path to `claude.exe`; when empty, the npm global install / PATH is scanned |
| `roles` | role → executor map (roles: planner/implementer/reviewer/judge; executors: claude/dsh/codex) |
| `workflows` | named flow → stage list (stages: design/implement/review/judge), any combination |
| `timeoutMs` | optional per-stage timeout in milliseconds |

Priority: **environment variables > `workbench.config.json` > built-in defaults**.

Supported environment variables: `DEEPSEEK_API_KEY` (or the name in `apiKeyEnv`), `DSH_ROOT`,
`DSH_EXE`, `DSH_CLI_JS`, `CODEX_EXE`, `CLAUDE_EXE`, `HUB_NO_BROWSER`.

Since v0.2 every successful stage snapshots all docs + `status.json` into
`jobs/<id>/history/<timestamp>-<stage>/`; each job has a `.lock` file (same job cannot run twice at
once, different jobs can run in parallel); `hub set` validates transitions unless `--force` is given.
FAIL reports containing the literal `判定:PASS` in prose are no longer misread as PASS.
Multiple working directories can be attached with repeated `--add-dir`; they are stored in
`status.json` as `addDirs` and passed to every later stage.

> **Secrets belong in environment variables only.** Neither `workbench.config.json` nor this
> repository stores a key.

---

## Sample job

`assets/jobs/20261201-sample-hello/` is the smallest job that goes through the whole pipeline:

- **Spec**: implement `greet(name)` and exercise spec → implementation → review → decision
- **Implementation**: lists changed absolute paths, verification steps, and ambiguous edge cases
- **Review**: Codex checks every acceptance criterion and returns PASS
- **Decision**: accepted, with the decision recorded

Use it to see what a handoff looks like. Adding `--with-jobs` on install copies it into the
new workbench.

---

## Migration / backup

```bash
# Old machine: package the program + built-in sample; --with-jobs also includes local jobs
node scripts/setup.mjs sync --from "C:\AI_Project\collab"
node scripts/setup.mjs export --with-jobs

# New machine: install and run diagnostics
node scripts/setup.mjs install --root "C:\AI_Project\collab" --with-jobs
node scripts/setup.mjs doctor
```

Note: the "project" path inside job records is an absolute path from the old machine. If the
path differs on the new machine you can still browse the history, but running the job reports
"working directory has been deleted". To re-run it, update `project` in `status.json` or
create a new job.

---

## Security

- The UI listens on `127.0.0.1` only and uses a random token generated at each start
- `hub review` uses the `read-only` sandbox; `hub dsh` uses `workspace-write`, which can only
  write to the working directory and the handoff directory
- Never use `danger-full-access`
- **No secrets are stored** in this repository or in the workbench config; `config.json` and
  `workbench.config.json` are git-ignored
- See [`assets/workbench/SECURITY.md`](assets/workbench/SECURITY.md) for details

---

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `review` cannot find codex | Different install location | Set `codexExe` or `CODEX_EXE` |
| `dsh` cannot find DeepSeek Harness | Different install location | Set `dshRoot` or `DSH_ROOT` |
| `dsh` reports a missing API key | Environment variable not set | `setx DEEPSEEK_API_KEY "sk-..."`, then open a new terminal |
| Job is done but the state did not update | The run was interrupted or the implementer forgot to update `status.json` | The workbench records `impl` automatically; or run `hub set <id> <state>` |
| "Working directory has been deleted" after moving machines | The record holds an old absolute path | View history only; to re-run, fix `project` or create a new job |
| The UI will not open | The studio window was closed | Double-click `bin\studio.cmd` again |

---

## Known limitations

- **Windows-first**: paths, sandboxes, and DSH installation are designed for Windows; other
  platforms need adaptation
- **No browsers inside the DSH sandbox**: the headless sandbox blocks named pipes, so Chrome /
  Firefox cannot start. Verify with `node --check`, text checks, or a pure-Node fake DOM test
- **The three harnesses may run the same model**: cross-review independence is limited; confirm
  high-risk conclusions yourself
- **Concurrency**: one job has a `.lock` file and cannot run twice at once, but do not point two
  studio instances at the same `jobs` directory (listing/archiving is not a cross-process transaction)
- Job records are not portable for direct execution (absolute paths); they are best for
  browsing and archiving

---

## For AI agents

- Read `AGENTS.md` first, then the job's `00-spec.md`
- Write only files for your role: orchestrator writes `00-spec.md` / `90-decision.md`,
  implementer writes `10-impl.md`, reviewer writes `20-review.md`; `status.json` is updated by
  the current owner
- Handoffs must be self-contained: goal, constraints, absolute paths, verification commands,
  and expected output all belong in the files
- `status.json` is the source of truth; update it as soon as you finish
- Put anything ambiguous under "Open questions" instead of changing the requirements
- When a spec says "only write to X", list the handoff files as an explicit exception

---

## License

MIT — see [LICENSE](LICENSE).
