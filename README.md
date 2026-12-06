English | **[中文](README.zh-CN.md)**

# scratch-toolchain

Collaborate on Scratch / TurboWarp projects through git. The `.sb3` zip is unpacked into an
expanded, diff-friendly tree on commit, and repacked back into a `.sb3` after checkout / merge
so the editor stays in sync. The tree is the single source of truth in git; the `.sb3` is
gitignored and regenerated automatically.

## Packages

This repository is a small monorepo with two packages:

| Package | Role | README |
|---|---|---|
| [`scratch-git/`](./scratch-git) | The vanilla-Scratch workflow: CLI (`git palette`), git hooks, `.sb3` ↔ tree conversion, conflict handling. Owns the user-facing surface. | [README](./scratch-git/README.md) |
| [`extension-git/`](./extension-git) | Extension discovery, resolution and registration (custom + built-in TurboWarp extensions). Owned by `scratch-git` as a dependency. | [README](./extension-git/README.md) |

External dependencies (consumed by both packages, not vendored):

- [`parse-sb3-blocks`](https://github.com/palette-community/parse-sb3-blocks) — I/O-free
  scratchblocks parser / serializer. The `scratch-git` package must be developed against its
  source tree (see *Development* in `scratch-git/README.md`).
- [`scratch-sandbox`](https://github.com/palette-community/scratch-sandbox) — CommonJS shim
  for evaluating custom extension `getInfo()` source safely.
- `extensions/turbowarp/` (git submodule) — sparse checkout of TurboWarp's
  [`scratch-vm`](https://github.com/TurboWarp/scratch-vm) for the canonical built-in extension
  block metadata (`pen`, `music`, …).

## What You Get

```
┌─────────────────────────────────┐
│  external editor (TurboWarp)     │
│  MyProject.sb3  ←→  MyProject.sb3│
└────────────────┬────────────────┘
                 │ git palette commit / editor-sync
┌────────────────▼────────────────┐
│  scratch-git  ──depends on──►   │
│  (CLI, hooks, .sb3↔tree)   extension-git   │
│                    (resolve / register)   │
└────────────────┬────────────────┘
                 │
┌────────────────▼────────────────┐
│  expanded tree in git            │
│  .palette/  roles/  .scratchdeps │
└─────────────────────────────────┘
```

A typical round:

1. In the editor: `Export` → `MyProject.sb3`.
2. `git palette commit MyProject.sb3 -m "import v1"` — pre-commit hook unpacks the `.sb3`
   into `.palette/` + `roles/`, removes the staged `.sb3`, and commits the tree.
3. Collaborate: review the diff in scratchblocks text (`.sb` files) and JSON
   (`project.json`), merge, resolve conflicts.
4. `git checkout` / `git merge` — post-checkout / post-merge hook regenerates `MyProject.sb3`
   from the tree (skipped if conflicts are unresolved).
5. Reopen `MyProject.sb3` in the editor. Repeat.

## Round-trip Fidelity

The expansion ↔ repack cycle is **byte-identical** for every project: `project.json`
rebuilt from the tree serializes to exactly the same bytes as the source. This holds
for shadow blocks, original block ids, coordinates, mutations, field ids, comments,
dead blocks, blocks shared by several parents and unregistered extension blocks.

The design is deliberately single-source: every entry of a target's `blocks` map is
stored verbatim as a `// @block <keyJson> <blockJson>` payload in
`roles/<name>/<name>.sb` (see [palette-sb v1](./scratch-git/README.md#palette-sb-v1)).
`.palette/project.json` holds the same project with each target's `blocks` emptied,
so there is no duplicate block graph, no positional sidecar and no id-remapping
heuristic. Extensions are used only to render the readable scratchblocks lines; a
missing extension can never lose a block on export.

Use `git palette verify project.sb3` to check byte-level fidelity yourself.

## Install / Use

Install the CLI once:

```sh
npm install github:palette-community/scratch-toolchain#packages/scratch-git
```

Then, in a Scratch / TurboWarp project repo:

```sh
git palette init MyProject
git palette install
git palette commit MyProject.sb3 -m "import v1"
```

See [`scratch-git/README.md`](./scratch-git) for the full command list, layout, and
workflow.

## Layout

```
scratch-toolchain/
├── README.md                 # this file
├── scratch-git/              # vanilla workflow package (CLI, hooks, parser glue)
├── extension-git/            # extension discovery/registration package
├── extensions/turbowarp/     # git submodule: sparse TurboWarp scratch-vm extensions
└── test_sb3/                 # local test fixtures (not part of any package)
```

## Development

This checkout uses **workspace-local `file:` dependencies**: both packages declare
`parse-sb3-blocks` and `scratch-sandbox` as `file:../../<repo>`. The repositories must
therefore sit side by side in one workspace directory:

```
palette-community/
├── parse-sb3-blocks/
├── scratch-sandbox/
└── scratch-toolchain/
```

`npm install` keeps these as symlinks, so parser edits take effect immediately. This is
a development-time arrangement; replace the `file:` specs with pinned GitHub commit
SHAs before publishing. `extensions/turbowarp/` is a git submodule and must be checked
out for built-in extension labels.

Run the tests from each package:

```sh
cd scratch-git && node --test "test/*.test.js"
cd ../extension-git && node --test "test/*.test.js"
```

The `scratch-git` suite includes byte-level round trips over the real `.sb3` fixtures in
`../public/` (skipping the 174 MB `LOS.sb3`).

## License

MPL-2.0.
