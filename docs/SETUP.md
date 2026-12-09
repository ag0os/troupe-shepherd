# Shepherd setup

Follow these steps on a fresh machine. Shepherd keeps workspace state on disk; machine settings and logins need their own setup.

1. **Prerequisites.** Install git, `jq` and Bun. On macOS, Homebrew can supply git and `jq`. The status line below needs `jq`; Bun 1.2.22 installs dependencies and builds Shepherd.

2. **Harnesses.** Install Claude Code, the required default backend, and optionally the Codex CLI. Sign in to each harness you intend to use. `codex login` runs per Codex home, so authenticate each home separately.

3. **Herdr, optional.** Install the Herdr binary, then run `herdr integration install claude` and, if using Codex, `herdr integration install codex`. These hooks let panes report agent state. Shepherd also runs without Herdr.

   **herdr-core, optional.** As another host, beside the TUI or instead of it, install herdr-core (`hc`, 0.1.22 or later) and, for a window, the Herdr app, each by its own instructions. No hook is installed for it: Claude Code 2.1.332 and Codex 0.172.0 were seen to report their state to core by themselves, and an older harness may report nothing, in which case its sessions show no status and a Shepherd leaves their terminals alone. Let the Herdr app start the core, or start it yourself with `hc server start` from a login shell that is outside any agent's terminal and outside a Herdr pane. Never let an agent's first `hc` command start it: a core hands the environment it started with to every terminal it opens. Put `shepherd` where the core's own PATH finds it, a link beside `hc` being the plain way: a PATH line in a shell rc is not enough, because a program the core starts directly, an agent started with `hc run` for one, reads no rc. `shepherd tool doctor` run from an app tab does not show this, since the tab's shell reads the rc; run by its full path in a terminal the core started directly, it shows the gap, with the link as its remedy. Launch `shepherd` inside a core terminal, an app tab for example; its header then reads `Terminal host: herdr-core`. A Shepherd uses the host it was launched in, and both can be installed. On core a Shepherd manages the terminals of its own work itself: it starts its delegates, sends them follow-ups, answers their dialogs where its brief settles the answer, stops and removes them, and at a handoff starts its successor with a tab of its own in your window; once you type a message to the successor in its tab, or the app marks its record as a tab, it closes the outgoing session's terminal and its tab, without asking you. A Shepherd does not put its delegates in your window on its own, and at a handoff the outgoing session's delegates leave the window and stay in core, where the successor finds them; ask the Shepherd to show one and it gives it a tab, and at a fresh start, or once it has closed the outgoing session after a takeover, a Shepherd that has a tab in your window names the delegates it inherited that are outside it and offers, once each, to show them. Three things stay yours: a delegate's question that needs your judgment, which the Shepherd brings to you; a terminal the Shepherd will not act on because it cannot tell what runs there, which it names to you; and sending the successor a message in its tab, as the outgoing session's last message asks, after keeping it as a tab in the app where the app gave it none. Until the successor closes it, the outgoing session stays open on your screen, handed over and idle; if you type to it, it points you to the session that took over. Do not close its tab yourself: the successor closes it. Labels on terminals are a record among your own sessions, not a lock: anything that runs under your account can change them. A Codex Shepherd is not supported on herdr-core in this version; Codex delegates are.

4. **Shepherd.** Clone this repository, enter it, run `bun install --frozen-lockfile`, then `bun run compile shepherd`. The install fetches Troupe from GitHub at the commit `troupe-pin.json` names. Put the repository's `bin/` directory on PATH in your shell configuration so `shepherd` resolves to the binary you built, and keep `packages/` beside `bin/`: the binary reads its base packages from there. `shepherd --version` should print both origins without a marker ([STAMPS.md](STAMPS.md)).

5. **Claude Code settings.** In `~/.claude/settings.json`, or the settings file under `CLAUDE_CONFIG_DIR`, add `"crossSessionInbound": "accept"` for peer messages and this status line for the model and context percentage:

```json
"statusLine": {
  "type": "command",
  "command": "jq -r '\"\\(.model.display_name) \\(.context_window.used_percentage // 0 | floor)%\"'"
}
```

   Merge these properties into the settings object, keeping valid JSON. When launching Shepherds with permissions bypassed, also set `"skipDangerousModePermissionPrompt": true`.

6. **Codex homes.** Keep a home per account. In `~/.config/shepherd/config.json`, or `$XDG_CONFIG_HOME/shepherd/config.json`, configure the `codex` section with `home` or `homeFile`, and optional `model` and `effort`. The full keys are `codex.home` and `codex.homeFile`; the latter names a file whose first non-empty line supplies the home path. See [Shepherd's Tools section](SHEPHERD.md#tools). Log in with the selected home in `CODEX_HOME`. Herdr's Codex integration installs into `~/.codex`; for other homes, link its `hooks.json` and `herdr-agent-state.sh`.

7. **Code host.** Run `gh auth login` for each account you use and set up SSH keys. Follow the [software module's identity check rule](../packages/software/MODULE.md#rules-of-engagement) before writes and before trusting a 404.

8. **Workspaces.** Restore `.shepherd/` directories from backup, or run `shepherd tool init --master` in a root such as `~/shepherds` and `shepherd tool init` in each workspace beneath it. Launch `shepherd` in each and run the init conversation to agree its charter. Claude auto-memory is keyed by absolute path and does not travel with the workspace.

9. **Check.** Run `shepherd tool doctor` and apply the edits it prints by hand. It reads settings without changing them. Then run `shepherd tool check` from the root to check workspace state.

## Independent installation proof

Bun 1.2.22 is the reference version. `scripts/prove-installation.ts` proves that one commit installs and builds on its own:

```sh
bun scripts/prove-installation.ts --commit <full commit> --parent <empty directory> --evidence <evidence directory> --avoid <root> [--avoid <root>]...
```

Before cloning it refuses a parent that is not an empty directory, is inside Git, sits below a Git, `.shepherd` or `node_modules` ancestor, or lies within an avoided root; every avoided root must exist. It clones the commit from this repository (or `--source`) into `<parent>/shepherd`, then, with an environment built from an allowlist (`LANG`, `LC_*`, `TERM` and `TMPDIR` are kept; every other inherited key, credentials, proxies and runtime options included, is dropped, and the report names each dropped key, never a value) plus a scratch HOME, configuration and Bun cache, runs a frozen install, the resolution guard, typecheck, Biome, the full suite (one rerun on the same head if it fails, both logs kept) and `bun run compile shepherd`. It checks that `bin/` holds exactly `shepherd`, that `--version` prints both origins unmarked, that the installed framework matches the pin, that doctor finds the binary on PATH with `packages/` beside it, and that the clone's tracked files still equal the commit. It scans the generated entry and the binary for each avoided root's path. Each avoided root is first read without the denial, a control that must print `READABLE`. Only the clone runs unsandboxed: on macOS every other process, the checkout included, runs under a one line `sandbox-exec` profile denying reads of the avoided roots, shown to bite before anything else runs by a probe of each root that must print `EPERM` or `EACCES`; elsewhere only the control runs and the report records that no denial ran. `--drop-avoided-path` takes PATH entries inside an avoided root out of the consumer environment. The report is `installation.json` in the evidence directory, beside each step's streams.

The resolution guard can also run on its own: `bun --no-install scripts/resolution.ts` checks that Troupe's runtime imports (`typescript`, `yaml`, `zod`) resolve to this package's own `node_modules` at the locked versions under the runtime, `bun test`, `bun build` and `tsc`, with no `NODE_PATH`.

Nested Bun processes, such as the compile script and eval harness children, carry no explicit `--no-install` flag. Bun 1.2.22 auto-installs by default only when it finds no `node_modules` above the importing file, and Troupe is installed inside this package's `node_modules`, so every lookup from it has one. That is a reading of the layout, not a measurement: offline, an undeclared import fails with the same not-found error from inside the installed Troupe and from a directory with no `node_modules` at all, so the probe does not tell the two apart. The resolution guard and the bundled versions are the locked-resolution evidence.
