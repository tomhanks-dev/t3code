# Personal fork operations

This repository owns the product, local agent skills and maintenance tooling on
`dev`. `main` remains an upstream mirror. Keep the canonical checkout on
`dev`; use sibling worktrees for independent feature work. `FORK.md` is the
tracked record of personal behavior, connection points and verification commands.

## Installation-local configuration

Run `python3 scripts/personal-fork/manage.py paths` from any worktree. Git's common
directory identifies the canonical checkout, whose ignored `.t3-fork/` directory
holds shared configuration and state. Worktrees must not become separate release
controllers. A new clone requires explicit configuration before deployment.

Copy `scripts/personal-fork/hosts.example.json` and `settings.example.json` into
that directory as `hosts.json` and `settings.json`, and replace the placeholders.
Missing configuration blocks release operations; examples are not a usable cohort.

- `hosts.json` lists ALL required hosts, installation paths and persistent-data
  paths. An unreachable host remains required; removal needs the maintainer's decision.
- `settings.json` contains signing identity, bundle ID and launchd label. Keep
  credentials in existing subscription, SSH and Keychain authentication systems.
  Signing identity `-` selects ad hoc signing for local personal builds; distribution
  to other users requires an appropriate signing identity.
- `state/` holds observed revisions, pending decisions, task/thread IDs, release
  manifests and recovery journals. Preserve it when relocating an installation.
  Accepted personal behavior belongs in tracked `FORK.md`, not this local queue.
- `builds/`, `staging/`, `tooling/`, `artifacts/`, logs and backups are generated
  or installation-local files. The whole `.t3-fork/` directory is ignored.

`python3 scripts/personal-fork/manage.py status` inspects live host state.
`./update-personal.sh` builds the current pushed `dev` revision on all hosts
and queues deployment. Host/configuration failures never narrow the cohort.

## Feature development

Independent feature threads start in worktrees from fetched `dev`; side chats
share their parent's workspace and feature. `t3.json` sets worktree mode and the
base ref. Project settings may override the mode, so remove an old explicit Local
override in Project Defaults if new chats still start locally. Explicit branch
choices support stacked work. Agent-created threads use an explicit worktree
workspaceStrategy; release/inspection threads stay rooted.

Use `t3-fork-feature` for implementation. It registers a feature, verifies it and
pushes its feature branch plus an exact-commit `t3-ready/ID/SHA` annotated tag.
These tags make readiness discoverable across clones; they are operational
metadata, not a second behavior manifest. A source host must be in the release
inventory for its activity to be verified. Feature completion does not publish to
`dev` or stage a release. Side chats cannot mark the shared feature ready
independently. To resume a ready feature, withdraw readiness before editing.

From the feature worktree:

```sh
python3 scripts/personal-fork/workflow.py register FEATURE --summary "Outcome" --thread THREAD_ID
python3 scripts/personal-fork/workflow.py ready FEATURE --checks "Commands and actual results"
python3 scripts/personal-fork/workflow.py withdraw FEATURE
```

Register prerequisites with repeated `--depends FEATURE`. Explicit stacks must
contain the dependency's committed work. Preserve existing unknown worktrees;
register them only after inspecting their baseline, ownership and actual state.
Do not mark them ready merely because the agent's previous turn ended.

## Explicit releases

Ask `t3-fork-release` to release all ready features plus upstream. Hold
`manage.py lock-run` in a persistent tty through integration/publication. The
coordinator serializes state writes separately and stores resumable snapshots in
canonical `.t3-fork/state/releases/`. A snapshot freezes exact inputs, so newly
ready features wait for the next release. The candidate ordinary-merges features
in dependency order, then upstream. Review EVERY `FORK.md` behavior and interactions
between features; mechanical conflict repair is autonomous, product ambiguity is
recorded in `state/decisions.md`. Preserve blocked candidates.

```sh
python3 scripts/personal-fork/workflow.py list
python3 scripts/personal-fork/workflow.py freeze RELEASE_ID
python3 scripts/personal-fork/workflow.py integrate RELEASE_ID
# Check the returned candidate, including check:changed against its pinned dev revision.
python3 scripts/personal-fork/workflow.py verify RELEASE_ID --checks "Actual results"
python3 scripts/personal-fork/workflow.py publish RELEASE_ID
python3 scripts/personal-fork/workflow.py stage RELEASE_ID
python3 scripts/personal-fork/workflow.py report RELEASE_ID
```

Start with `workflow.py finalize` to finish cleanup of earlier installed releases;
a verified newer cohort containing that release also qualifies. Use a unique
lowercase release ID. `verify` records evidence; it does not run the
checks for the agent. Publication rejects a changed candidate or concurrent
`dev` advance. Reconcile and reverify rather than force pushing. Builds run
once per host from the exact published result. The normal release request covers
publication/staging and eligible cleanup, without a separate confirmation step.
Analysis and prototype requests do not authorize a release.

Finish the staging turn and leave shutdown to the independent worker. On a
later release-status/finalize request, inspect live status, run
`workflow.py cleanup RELEASE_ID`, then `workflow.py report RELEASE_ID`. The report
lists included features, excluded work, checks, commit and cleanup outcomes. Add
upstream highlights and per-host live state to the human handoff.

Cleanup requires that every inventoried host runs the exact release. It protects
changed branches, dirty workspaces and T3 ownership. Chat-owned worktrees are
retired through T3's Storage cleanup; a Git script never removes a directory
behind a resumable chat. An orphan source may be removed only with no runtime or
workspace processes. Unknown activity defers removal. Source cleanup runs on its
owning machine, with exact-head checks and compare-and-delete refs. Conditional
deletes may use a SHA lease; rewriting `dev` or `main` remains prohibited.
Retained work is reported with the reason, not called cleaned. Build caches and
backups are outside feature-worktree cleanup.

`./update-personal.sh` remains a low-level way to stage already-published dev;
it does not gather features or merge upstream. Prefer the release skill.

## Daily upstream integration — 05:00 Europe/Zurich

The Mac maintenance task is authorized to execute the release procedure above:
freeze ready features and upstream, ordinary-merge in an isolated candidate,
review every `FORK.md` customization, run focused checks and `check:changed`,
verify, publish normally, build both required hosts and queue deployment.
A conflict or failed check preserves the candidate and prevents publication.
An incomplete deployment journal blocks another release. Record actual results
in the bound maintenance thread and the durable release report.

Schedules use the T3 server's local timezone, which must be Europe/Zurich.
T3 must be running and the Mac awake; fixed-time occurrences more than ten
minutes late are skipped. Keep the old worker-side task paused.

## Weekly decisions — Sunday 21:00 Europe/Zurich

Read the queue, deployment journal, latest result and `state/weekly-review.json`
under canonical `.t3-fork/`. Reads need no integration lock. If no product or
recovery decision needs the maintainer, finish quietly. Mechanical repair belongs to an interactive maintenance turn.

For unresolved decisions, reuse an unanswered review or open one foreground T3
thread in this project with root workspace, source evidence, choices,
recommendation and concise questions. Read the returned thread link before
using it. Open it with the configured personal app and show one macOS notification;
delivery depends on notification settings. Keep undecided behavior intact.
Only the weekly review writes `.t3-fork/state/weekly-review.json`; record its
link/date and decision identifiers there. Acquire the integration lock before
editing the shared decisions queue after the maintainer answers. Send no external mail or
messages to other people; avoid duplicate interactive reviews.

## Deployment and recovery

`stage FULL_SHA` verifies publication on `dev`, builds immutable artifacts
for every host, and writes `state/pending.json` only after all pass. A queued
ancestor revision may be superseded under the release lock before cutover; its
record is archived and idle observations reset. Divergent queues or a cutover
journal block replacement. Failed builds leave the existing queue intact. Install the
logged-in Mac's worker with `python3 scripts/personal-fork/install-worker.py`;
it invokes `deploy` every five minutes while the Mac is awake and logged in.

For the first 30 minutes after staging, the worker requires two idle observations
at least a minute apart. Runs, turns, effects, requests, imminent schedules and
subprocesses count as activity. The worker rechecks for activity before and after
shutdown. Work arriving during shutdown can still be interrupted. Keep inventory
`infrastructure_commands` specific to known persistent transports.

On the first check at or after 30 minutes, the worker can restart busy hosts.
Restaging the same commit on the same hosts preserves the deadline. Both paths
require reachable hosts, matching inventory, valid artifacts and backup space.
The worker journals the change, stops the managed apps, confirms shutdown, backs
up each stopped database, activates both builds, starts both hosts and verifies
their running revisions. Never kill individual subprocesses to clear a guard.
Use `KillMode=mixed` for the managed Linux service so T3 Code can save
continuations before its provider processes exit. Preparation recognizes the
previous stock unit and preserves custom service overrides.

Keep **Continue threads after restarts** enabled in T3 Code's Maintenance
settings. During a timed restart the worker records unfinished run IDs on
either side of shutdown. After verification it checks for matching T3
continuations for up to 90 seconds. It never replays commands. Check
`state/last-deployment.json` or `state/recovery/<commit>.json` under
`.t3-fork/` for `review` entries by host and thread. A Mac notification gives
the count. Check a flagged thread before using **Resume**. Queues can pause,
approvals may need input, and interrupted commands may already have taken effect.

Partial cutovers stop retries and preserve the journal. Pointer-only failures
can restore/restart old binaries only before any new server starts. Incomplete
restoration keeps the cohort stopped. Once a new server starts, assume its data
may be migrated: old binaries may be incompatible. Inspect migration compatibility
and all hosts, finish forward or obtain the maintainer's decision on a data-restoring
rollback. Preserve backups; clear the journal only after verified recovery.

The old Ubuntu `t3code-upstream-sync.timer` is disabled and superseded.
`scripts/personal-sync.sh` refuses its obsolete nested-agent flow. Preserve the
old remote candidate/report until the daily flow accounts for their work.

## First installation on Kreditanstalt and worker1337

The local inventory pins each existing installation separately under `bootstrap`.
The initial cohort may differ only while every host matches those pins. The Mac
keeps its existing T3 home; worker1337 keeps `/home/tombanks/.t3`. Maintenance does
not create an active data copy. Before preparing an inactive Linux user service,
record the inventory and preparation phase in the local bootstrap journal. The
unit runs the fork's immutable `current/t3` and never an official runtime directory.
Run `python3 scripts/personal-fork/manage.py prepare` to journal and prepare
the inactive service. Preparation does not stop or start a server. Activation writes the remote
`~/.t3/fork-runner` pointer; the fork desktop's SSH runner uses it for all commands.
The existing official version directory remains untouched.

The first Mac installation preserves the development Electron app and its saved
launch command. Before any new runtime starts, failed activation can restore the
old pointer or resume that development launch. After a new runtime starts,
recovery requires inspecting the journal and migration compatibility. Artifact
manifests seal file contents, modes and symlinks. Verification checks environment
identity, an activation newer than the old runtime, the actual Linux process's
immutable executable path, the manifest, and the Mac code signature.
