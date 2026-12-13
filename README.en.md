# dsh-workspace-identity

[简体中文](./README.md) · [English](./README.en.md)

[![version](https://img.shields.io/badge/version-1.1.0-blue.svg)](https://github.com/greenscallionfish/dsh-workspace-identity/releases)
[![license](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)
[![platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg)]()

> Rename a workspace folder and keep DSH working. The plugin repairs paths and reclassifies sessions automatically; restart DSH once to finish recovery.

![Workspace rename recovery](docs/assets/hero-en.svg)

## What it fixes

DSH stores workspace paths in several places: the active session directory, `workspace.json`, session log headers, and plugin link paths. Renaming a folder can leave those references pointing to a path that no longer exists. This plugin identifies the renamed workspace and repairs the references it owns.

![Recovery flow after a workspace rename](docs/assets/flow-en.svg)

## Install

```sh
dsh plugin --profile desktop add github:greenscallionfish/dsh-workspace-identity
```

For local development, link from a stable directory outside any workspace that may be renamed:

```powershell
dsh plugin --profile desktop add link:D:/dsh-plugins/dsh-workspace-identity
```

Restart DSH after installing or upgrading. A linked plugin installed inside a renamed workspace may become unavailable; the plugin checks for this layout and reports a warning.

## What happens after a rename

| When | Automatic action |
|---|---|
| About 2 seconds later | Finds the workspace by its UUID marker, updates the active session cwd and workspace registry path |
| While running | Keeps the old path invalid; it does not create a junction or duplicate folder |
| On the next DSH startup | Repairs session log headers, validates and migrates logs, then reattaches sessions to the workspace |

**You need to restart DSH once after renaming.** A running host holds the session log open, so the plugin safely repairs the header only during startup. This avoids splitting or losing session history.

## Configuration

```yaml
- id: workspace-identity
  name: 'dsh-workspace-identity'
  config:
    searchDepth: 2
    pollIntervalMs: 2000
    repointRegistry: true
    markAllWorkspaces: true
    repairSessionHeaders: true
    auditLinks: true
    createJunction: false
```

`createJunction` is off by default to keep a single canonical path. Each workspace can receive a `.dsh-workspace-id` UUID marker; add it to your project `.gitignore` if appropriate.

## Safety and boundaries

- Active session logs are not rewritten while a writer holds them. Startup repair backs up the original, changes only the header frame, verifies the result, and keeps the backup.
- Unmarked folders are left untouched; the plugin does not guess workspace identity.
- Cross-drive moves are outside automatic discovery; use [dsh-workspace-mover](https://github.com/PianoPrince/dsh-workspace-mover) for those cases.
- If the plugin is linked from inside a renamed workspace, move it to a stable location and relink it.
- Missing DSH services degrade the affected feature and are reported rather than crashing the host.

## Health check after a DSH upgrade

Call `workspace_identity_status` and check for `healthy: true`. The result lists missing interfaces and local record paths if the host API has changed. Also confirm the plugin remains enabled and the host log contains no storage-format degradation warning.

## Development checks

```powershell
npm run check
```

See [CHANGELOG.md](./CHANGELOG.md) for release history and [LICENSE](./LICENSE) for license terms.
