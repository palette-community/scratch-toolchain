**[English](README.md)** | 中文

# scratch-toolchain

通过 git 协作 Scratch / TurboWarp 项目。`.sb3` zip 在 commit 时被解包为展开的、diff 友好的
目录树，checkout / merge 后再重新打包回 `.sb3`，让编辑器始终与树同步。展开的目录树是 git
中存储的唯一事实源；`.sb3` 被 gitignore 并自动重新生成。

## 包

本仓库是一个包含两个包的小型 monorepo：

| 包 | 角色 | README |
|---|---|---|
| [`scratch-git/`](./scratch-git) | vanilla Scratch 工作流：CLI（`git palette`）、git hook、`.sb3` ↔ 树转换、合并冲突处理。拥有面向用户的接口。 | [README](./scratch-git/README.md) |
| [`extension-git/`](./extension-git) | 扩展发现、解析与注册（自定义 + 内置 TurboWarp 扩展）。作为 `scratch-git` 的依赖被拥有。 | [README](./extension-git/README.md) |

外部依赖（两个包都消费，但不在本仓库内）：

- [`parse-sb3-blocks`](https://github.com/palette-community/parse-sb3-blocks) — I/O-free
  的 scratchblocks 解析器 / 序列化器。`scratch-git` 必须针对其源码树开发（见
  `scratch-git/README.md` 的 *开发*）。
- [`scratch-sandbox`](https://github.com/palette-community/scratch-sandbox) — 用于在受限
  CommonJS shim 中安全执行自定义扩展 `getInfo()` 源码。
- `extensions/turbowarp/`（git 子模块）— TurboWarp [`scratch-vm`](https://github.com/TurboWarp/scratch-vm)
  的 sparse checkout，用于规范的内置扩展块元数据（`pen`、`music`……）。

## 你得到什么

```
┌─────────────────────────────────┐
│  外部编辑器（TurboWarp）         │
│  MyProject.sb3  ←→  MyProject.sb3│
└────────────────┬────────────────┘
                 │ git palette commit / editor-sync
┌────────────────▼────────────────┐
│  scratch-git  ──依赖──►          │
│  （CLI、hook、.sb3↔树）    extension-git     │
│                    （resolve / register）   │
└────────────────┬────────────────┘
                 │
┌────────────────▼────────────────┐
│  git 中展开的目录树              │
│  .palette/  roles/  .scratchdeps │
└─────────────────────────────────┘
```

一个典型回合：

1. 在编辑器里：`Export` → `MyProject.sb3`。
2. `git palette commit MyProject.sb3 -m "import v1"` —— pre-commit hook 把 `.sb3` 解包为
   `.palette/` + `roles/`，移除暂存的 `.sb3`，commit 整个树。
3. 协作：审阅 scratchblocks 文本（`.sb` 文件）和 JSON（`project.json`）的 diff，合并，解决冲突。
4. `git checkout` / `git merge` —— post-checkout / post-merge hook 从树重新生成
   `MyProject.sb3`（未解决冲突时跳过）。
5. 在编辑器里重新打开 `MyProject.sb3`。循环。

## 往返保真度

展开 ↔ 重新打包的循环对**所有项目都是字节一致的**：从树重建的 `project.json` 序列化后与源文件逐字节相同。shadow 积木、原始积木 id、坐标、mutation、字段 id、注释、死积木、被多个父积木共享的积木、未注册扩展积木，全部原样保留。

设计有意采用单源权威：每个 target `blocks` 映射的每一条记录都以 `// @block <keyJson> <blockJson>` 载荷原样存入 `roles/<name>/<name>.sb`（见 [palette-sb v1](./scratch-git/README.md#palette-sb-v1)）。`.palette/project.json` 保存同一项目但清空各 target 的 `blocks`，因此没有重复的积木图、没有坐标旁路文件、也没有 id 重映射启发式。扩展只用于渲染可读的 scratchblocks 行；缺少扩展绝不会导致导出时丢块。

可以运行 `git palette verify project.sb3` 亲自校验字节级保真度。

## 安装 / 使用

一次性安装 CLI：

```sh
npm install github:palette-community/scratch-toolchain#packages/scratch-git
```

然后，在 Scratch / TurboWarp 项目仓库里：

```sh
git palette init MyProject
git palette install
git palette commit MyProject.sb3 -m "import v1"
```

完整命令列表、布局和工作流见 [`scratch-git/README.md`](./scratch-git)。

## 布局

```
scratch-toolchain/
├── README.md                 # 本文件
├── scratch-git/              # vanilla 工作流包（CLI、hook、解析器粘合）
├── extension-git/            # 扩展发现/注册包
├── extensions/turbowarp/     # git 子模块：sparse 的 TurboWarp scratch-vm 扩展
└── test_sb3/                 # 本地测试 fixture（不属于任何包）
```

## 开发

每个包都有自己的 `npm test` 和 `README`。典型设置：

本 checkout 使用 **workspace 本地 `file:` 依赖**：两个包都把 `parse-sb3-blocks` 和
`scratch-sandbox` 声明为 `file:../../<repo>`。因此这些仓库必须并排放在同一 workspace 目录：

```
palette-community/
├── parse-sb3-blocks/
├── scratch-sandbox/
└── scratch-toolchain/
```

`npm install` 会保留这些软链，解析器的改动立即生效。这是开发期安排；发布前需把 `file:`
规格替换为固定的 GitHub commit SHA。`extensions/turbowarp/` 是 git 子模块，需要 checkout
才能得到内置扩展标签。

在各包内运行测试：

```sh
cd scratch-git && node --test "test/*.test.js"
cd ../extension-git && node --test "test/*.test.js"
```

`scratch-git` 测试包含对 `../public/` 下真实 `.sb3` 夹具的字节级往返测试（跳过 174 MB 的
`LOS.sb3`）。

## 许可证

MPL-2.0.
