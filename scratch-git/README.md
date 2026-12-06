# scratch-git

The vanilla-Scratch half of the [scratch-toolchain](https://github.com/palette-community/scratch-toolchain)
collaboration workflow. Stores a Scratch / TurboWarp project in git as an **expanded,
diff-friendly tree** instead of an opaque `.sb3` zip. The `.sb3` is unpacked into
`.palette/` + `roles/` by a `pre-commit` hook on commit, and repacked back into a `.sb3`
by `post-checkout` / `post-merge` hooks after the tree changes. Tool output is stable,
English-only text (safe to parse from scripts).

The CLI is exposed as the `git palette` subcommand (the historical name — kept for
backward compatibility with existing hooks and muscle memory). Extension discovery and
registration is the sibling [`extension-git`](../extension-git) package; `scratch-git` depends
on it for every conversion.

English | **[中文](README.zh-CN.md)**

## Table of Contents

- [Installation & Usage](#installation--usage)
- [Managed Repository Layout](#managed-repository-layout)
- [Commands](#commands)
- [Workflow](#workflow)
- [Merge Conflict Handling](#merge-conflict-handling)
- [Round-trip Fidelity](#round-trip-fidelity)
- [How It Works (hooks)](#how-it-works-hooks)
- [Extension Dependencies (`.scratchdeps`)](#extension-dependencies-scratchdeps)
- [Development](#development)
- [License](#license)

---

## Installation & Usage

```sh
npm install github:palette-community/scratch-toolchain#packages/scratch-git
```

(or install the whole monorepo at the repo root and depend on the `scratch-git` workspace)

`scratch-git` is discovered by git as the `git palette` subcommand. In a project repo:

```sh
git palette init MyProject     # scaffold .palette/, README.md, .scratchdeps, .gitignore
git palette install           # point core.hooksPath at the tool's hooks
git palette commit MyProject.sb3 -m "import v1"   # force-stage the gitignored .sb3
```

After `commit`, the repo stores only the expanded tree; `MyProject.sb3` is gitignored and
regenerated automatically whenever you `git checkout` / `git merge`.

## Managed Repository Layout

```
<repo root>/
├── .palette/
│   ├── type.json            # {"type":"project"}
│   ├── meta.json            # advisory: {name, importedAt, tool, source}
│   ├── project.json         # authoritative project data (pretty-printed, source key order kept)
│   ├── assets.json          # asset index: {"<md5ext>": {target, kind, name}}
│   ├── extensions/          # (optional) parsed extension block-metadata snapshots
│   └── cache/               # locked extension downloads (preserved across rebuilds)
├── roles/
│   ├── stage/               # isStage
│   │   ├── stage.sb         # blocks only (scratchblocks text)
│   │   ├── costumes/*.ext
│   │   └── sounds/*.ext
│   └── <SpriteName>/
│       ├── <SpriteName>.sb # blocks only
│       ├── costumes/*.ext
│       └── sounds/*.ext
├── .scratchdeps             # extension dependency declarations + version locks
└── README.md                # scaffolded by `init`
```

Directory names are English (`roles/`, `stage/`, `costumes/`, `sounds/`); `<SpriteName>` is the
target name from `project.json`, kept verbatim. Each `.sb` file is a **palette-sb v1** document:
a readable scratchblocks projection plus one `// @block` payload comment per entry of that
target's `blocks` map. The payloads are verbatim sb3 JSON and are the only source of blocks on
export. `.palette/project.json` stores the project with every target's `blocks` emptied.

## palette-sb v1

A `.sb` file has two layers:

```
// palette-sb/1
when @greenFlag clicked
// @block "hat" {"opcode":"event_whenflagclicked","next":"mv",...}
move (10) steps
// @block "mv" {"opcode":"motion_movesteps","inputs":{"STEPS":[1,[4,"10"]]},...}
```

- Lines starting with `// @block ` carry the JSON-encoded map key followed by the
  **verbatim** sb3 block object. They are the authority for export.
- Everything else is ordinary scratchblocks text — what git diffs, three-way merges and
  humans edit. Lines starting with `//` (other than payloads) are comments.
- Blocks whose opcode cannot be rendered (unregistered extensions) still have their payload;
  they simply get no readable line. Shadow blocks, dead blocks and shared blocks likewise live
  in payloads only.

**Manual editing:** change the scratchblocks lines with any text editor and commit. On export,
`syncEditedBlocks` compares the readable text with a fresh render of the payloads. If they are
identical, payloads are used untouched (zero diff); if they differ, the edited stacks are parsed
with `parse-sb3-blocks` and folded back while preserving original block ids, coordinates,
shadows, mutations, comments and all blocks outside the edited stacks.

**Merging:** conflicts are resolved in the readable scratchblocks layer with normal git
three-way merge; payload comments merge alongside them. After resolution, export re-validates
the text against the payloads before rebuilding the `.sb3`.

## Commands

| Command | Purpose |
|---|---|
| `git palette install` | Set `core.hooksPath` → tool hooks; ensure `.gitignore` (`*.sb3`, `node_modules/`) |
| `git palette init [name]` | Scaffold `.palette/`, `README.md`, `.scratchdeps`, and `.gitignore` |
| `git palette import <file.sb3>` | Manually unpack a `.sb3` into the tree (no commit) |
| `git palette export [-o out.sb3]` | Pack the tree back into a `.sb3` (verbatim blocks from `.sb` payloads + non-block skeleton + assets) |
| `git palette commit [sb3...] -m <msg>` | Force-stage the gitignored `.sb3`(s) and commit (pre-commit auto-unpacks) |
| `git palette status` | Compare the working-tree `.sb3` against the committed tree; list differing files |
| `git palette verify <file.sb3>` | Verify byte-identical round trip through palette-sb text |
| `git palette diff [a.sb3 b.sb3]` | No args: `git diff` of the tree; with two `.sb3`: compare their scratchblocks text |
| `git palette conflicts` | List unresolved merge conflicts in the palette tree (tagged text / binary) |
| `git palette resolve <file> [--ours\|--theirs]` | Resolve a binary asset conflict: check out a side and `git add` |
| `git palette editor-sync` | Manually regenerate the editor `.sb3` from the tree (called by post-checkout/post-merge) |
| `git palette deps <list\|lock>` | Inspect / lock extension dependencies |
| `git palette extmeta` | Parse locked extension JS into `.palette/extensions/<id>.json` block-metadata snapshots |

## Workflow

```
external editor (TurboWarp / website)
        │  export MyProject.sb3
        ▼
git palette commit MyProject.sb3
        │  pre-commit hook
        │   from index read blob → unpack → rebuild roles/ + .palette/ → git rm --cached *.sb3 → git add tree
        ▼
git object store = expanded tree (single source of truth)
        │
        ├─ collaborate: git palette diff / status to review block-text changes
        ├─ merge: git palette conflicts / resolve
        │
        └─ checkout / merge → post-checkout / post-merge hook
              git palette editor-sync → regenerate MyProject.sb3 for the editor
external editor reopens MyProject.sb3 → next round
```

The `.sb3` is the "currency" between the editor and the repo — it never enters git (gitignored).
The expanded tree is the only truth stored in git; the two hooks keep the `.sb3` in sync
automatically.

## Merge Conflict Handling

The tree is a mix of human-readable text and binary assets, handled separately:

- **Text conflicts** (`.sb` / `project.json` / `assets.json` / `.scratchdeps`): normal 3-way git
  merge; resolve by editing the scratchblocks text directly. `git palette conflicts` tags these
  `text`. `.palette/meta.json` carries a non-deterministic `importedAt` timestamp and is ignored
  by `status` / comparison.
- **Binary conflicts** (assets `*.svg/*.png/*.wav/...`): git cannot text-merge; `git palette
  conflicts` tags these `binary`. Use `git palette resolve <file> --ours|--theirs` to take one
  side wholesale and `git add` it.
- **Reverse sync during conflicts**: `post-checkout` / `post-merge` detect unresolved conflicts
  (`git diff --diff-filter=U`) and **skip** regenerating the `.sb3`, so a half-conflicted tree
  never produces a broken `.sb3`.

## Round-trip Fidelity

Re-packing a tree produces a **byte-identical `project.json`** for every project — not merely a
functionally equivalent one. The `.sb` payloads carry each block object verbatim, so no id
remapping, coordinate sidecar or extension registration is involved in export.

| Project shape | Round-trip result |
| --- | --- |
| Any Scratch / TurboWarp project (vanilla, custom blocks, variables, lists, broadcasts) | **byte-identical** `project.json` |
| Shadow blocks, `[shadowId, blockId]` inputs, unreachable/dead blocks, blocks shared by parents | preserved verbatim in payloads |
| Extensions whose source is unreachable | blocks preserved verbatim; readable lines become `// unrenderable:` comments |
| Comments, mutations, field ids, coordinates, non-object block entries | preserved verbatim |
| Manual edits to the scratchblocks layer | edited stacks rebuilt; ids, coordinates and all other blocks preserved |

Run `git palette verify <file.sb3>` to check this on any project. If you edit the readable
layer, only the edited stacks change; everything else stays byte-identical.

## How It Works (hooks)

- `pre-commit`: find staged `*.sb3` → read each blob from the **index** (not the working tree) →
  unpack to the tree at the repo root → `git rm --cached` the `.sb3` and `git add` the tree. Idempotent.
- `post-checkout` / `post-merge`: run `editor-sync` → rebuild the gitignored `.sb3` from the tree
  (skipped when unresolved conflicts exist).

## Extension Dependencies (`.scratchdeps`)

```ini
# dependency declarations (extension version locking)
pen: builtin
myext: https://ext.turbowarp.org/foo.js
  sha256: ab12…
```

- `unpack` extracts from `project.json.extensions`: string → builtin; object (`extensionId`/`js`) → custom.
- `export` writes them back: builtin → string; custom → `{extensionId, js, type:'extension'}`.
- `deps lock` downloads custom extension JS into `.palette/cache/<id>.js` and records its sha256.

Actual extension discovery, URL/data: URL decoding, scratch-sandbox evaluation, and built-in
TurboWarp submodule registration live in the [`extension-git`](../extension-git) sibling
package; this one only invokes the public API (`resolveExtensions`,
`registerCachedExtensions`, `registerTurbowarpBuiltins`).

## Development

```sh
npm test            # node --test test/*.test.js
```

Round-trip, conflict, and git-flow integration tests run against temporary git repos.

Development against the live `parse-sb3-blocks` source (sibling repo):

```sh
rm -rf node_modules/parse-sb3-blocks
ln -s ../../parse-sb3-blocks node_modules/parse-sb3-blocks
```

`npm install` replaces the symlink with the published tarball; recreate it after every install.

## License

MPL-2.0.
