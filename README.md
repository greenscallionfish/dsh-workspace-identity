# dsh-workspace-identity

[简体中文](./README.md) · [English](./README.en.md)

[![version](https://img.shields.io/badge/version-1.1.0-blue.svg)](https://github.com/greenscallionfish/dsh-workspace-identity/releases)
[![license](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)
[![platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg)]()
[![tests](https://img.shields.io/badge/tests-108%20passing-brightgreen.svg)]()

> 在资源管理器里改掉工作区文件夹的名字之后，DSH 还能继续正常工作。
> 注册表在线更新，会话自动跟随、自动归类 —— 你只需要在改完后重启一次。

**一句话：工作区改名后，插件自动修复路径与会话归属；你只需重启 DSH 一次。**

![dsh-workspace-identity](docs/assets/hero.svg)

<p align="right"><img src="docs/assets/whale-girl.png" alt="鲸鱼娘" width="150"></p>

---

## 目录

- [为什么需要它](#为什么需要它)
- [行为总览](#行为总览)
- [安装](#安装)
- [工作原理](#工作原理)
- [配置](#配置)
- [与其它插件的分工](#与其它插件的分工)
- [已知边界](#已知边界)
- [常见问题](#常见问题)
- [质量保证](#质量保证)
- [版本](#版本)
- [License](#license)

---

## 为什么需要它

DSH 把一个会话绑定到工作区时，路径被记录在 **四个互相独立的地方**：

| 记录位置 | 谁在读它 | 文件夹改名后的后果 |
| --- | --- | --- |
| 会话运行时目录（projection） | 模型读写文件时的当前目录 | 首轮目录校验直接失败 |
| `workspace.json` → `workspaces[].path` | 文件沙箱、侧边栏分组 | 工作区指向已不存在的目录 |
| 会话日志头 `header.cwd` | 持久化归属、沙箱根目录 | 会话掉出工作区，显示「未分类」 |
| profile 中的 `link:` 安装路径 | 插件加载 | 插件显示「异常 / 包不可用」 |

手工修这四处既不现实也容易出错；本插件把它们全部接管。

## 行为总览

| 时刻 | 动作 | 是否需要你操作 |
| --- | --- | --- |
| 改名后 ~2 秒 | 会话 cwd 切到新路径，注册表 `path` **在线改写** | 否 |
| 改名后任意时刻 | 旧路径保持失效，**不创建链接、不留副本** | 否 |
| 下一次启动 DSH | 改写会话日志头 → 校验 → 迁移日志目录 → 自动归类 | 否 |
| 任何时候 | 检测 `link:` 装在工作区内的插件、工作区内的同名副本并告警 | 否 |

**唯一需要你做的事：改名后重启一次。**

原因只有一个：会话日志头只能在「没有写入方持有」时安全改写。宿主持有该会话的 append
句柄，绕过这一点去写会让日志分叉、丢失历史 —— 这是代价不对等的赌博，本插件不做。

## 安装

### 快速开始

1. 在 DSH 插件管理器安装本插件，或运行下方命令。
2. 正常重命名工作区文件夹，无需手工改注册表或会话目录。
3. 插件会在数秒内修复运行时路径；重启 DSH 一次完成历史会话迁移。

```sh
# 推荐：装成副本，完全不受工作区路径影响
dsh plugin --profile desktop add github:greenscallionfish/dsh-workspace-identity
```

本地开发时从**固定目录**链接：

```powershell
dsh plugin --profile desktop add link:D:/dsh-plugins/dsh-workspace-identity
```

> **不要把插件仓库放进会被改名的工作区。** `link:` 记录的是绝对路径，工作区一旦改名，
> 插件立刻显示「包不可用」。本插件会在启动时检测这种布局并记录警告。
> 安装或升级后需要重启 DSH（插件运行在宿主侧，热重载只替换客户端 bundle）。

## 工作原理

![修复链路](docs/assets/flow.svg)

```text
文件夹改名
   │
   ├─ 2 秒轮询 ──► 会话 cwd 失效？
   │                  └─ 用身份标记找回新目录 ──► workingDirectory.set()
   │                                              └► entity.mutate({ path })
   │                                                 （内存 + 磁盘同时更新）
   │
   └─ 下次启动 ──► 扫描 sessions/*/*/session.*.jsonl.zstd
                     ├─ 读取首帧 header
                     ├─ 旧 cwd 已消失？查 renames.json 得到新路径
                     ├─ 只重压首帧（其余帧逐字节保留）
                     ├─ 写入新项目目录 → 回读校验
                     ├─ 删除旧日志（备份保留）
                     └► entity.attachSession() 自动归类
```

三个关键实现细节：

🔖 **身份标记**　每个已注册工作区根部写入 `.dsh-workspace-id`（一行 UUID）。
改名后目录名变了，但 UUID 不变，据此可以确定「哪个新目录是原来那个」，
而不依赖名字相似度。可用 `markAllWorkspaces: false` 关闭。

🧬 **字节级日志迁移**　会话日志是 zstd 帧流，第一帧是一行 JSON header。
迁移时只重新压缩首帧，其余帧原样拼接，因此 **事件历史零改动**。
迁移前备份，迁移后回读校验，任何一步不符就回退并保留原文件。

🛡 **活动会话守卫**　正在运行的会话绝不被改写。启动瞬间没有 agent 存在，
因此启动修复天然安全；插件热重载时也会正确跳过。

## 配置

```yaml
- id: workspace-identity
  name: 'dsh-workspace-identity'
  config:
    searchDepth: 2              # 向上搜索几层目录（默认 2）
    pollIntervalMs: 2000        # 会话轮询间隔，最小 500（默认 2000）
    repointRegistry: true       # 是否在线改写工作区注册表
    markAllWorkspaces: true     # 是否给所有工作区写身份标记
    repairSessionHeaders: true  # 启动时是否迁移会话日志头
    auditLinks: true            # 是否检查 link 安装与影子副本
    createJunction: false       # 是否在旧路径建联接（默认关闭，见下）
```

`createJunction` 默认关闭：「旧路径仍然可用」本身就是一种路径歧义，
与本插件追求单一路径的设计相冲突，因此不推荐开启。

## 与其它插件的分工

| 方案 | 触发方式 | 覆盖面 |
| --- | --- | --- |
| [`dsh-workspace-mover`](https://github.com/PianoPrince/dsh-workspace-mover) | 手动点「搬家向导 / 会话修复」 | 完整：注册表 + 会话头 + 备份 + 回收站 |
| [`@reed-io/dsh-workspace-move`](https://github.com/ame-code/dsh-workspace-move) | 从其侧栏对话框移动 | 完整 |
| **本插件** | **全自动** | 运行时 cwd + 注册表 + 会话头迁移 + 自动归类 |

三者可以共存：侧边栏菜单项与命名空间互不冲突。已有历史归位需求时，
mover 的批量面板仍然是最快的路径。

## 更新 DSH 之后

升级 DSH **不需要重装插件**。建议花 30 秒按这份清单确认一次：

| # | 检查 | 期望结果 | 不符合时 |
| --- | --- | --- | --- |
| 1 | 插件页里的状态 | 仍显示「已启用」 | 几乎不会发生：v1.0.0 起引擎声明只有下界，不再因版本被禁 |
| 2 | 应用能否启动 | 正常打开 | 插件加载期已做兜底，不会把宿主拖垮 |
| 3 | 功能自检 | 让 agent 调用 `workspace_identity_status`，返回 `healthy: true` | 返回 `degraded` 时，把它给的 `missing` 数组贴给开发者即可定位 |
| 4 | 宿主日志 | 没有「降级模式」「DSH 可能改了存储格式」 | 有的话说明对应功能已停用，其余功能仍可用 |

**`workspace_identity_status` 会返回什么**

```json
{
  "healthy": true,
  "degraded": false,
  "missing": [],
  "message": "插件工作正常：接口齐全",
  "records": 7,
  "renames": 2,
  "paths": { "records": "…", "renames": "…", "report": "…" }
}
```

它还会列出 `workingDirectory` / `agents` / `workspaceRegistry` / `sessionPersistence`
这四类接口中哪些不可用——升级导致接口改名时，这是最快的定位方式。

## 版本兼容策略

**插件不会因为 DSH 升版本而被判定「不兼容」停用。**

| 机制 | 做法 |
| --- | --- |
| `engines.dsh` | 只写下界 `>=0.2.0-rc.1`，**不设上界** —— 未来 0.4 / 1.x 都不会被拒 |
| 服务依赖 | `inject = []`，不把任何服务声明为必需；缺服务时插件照常加载 |
| 服务读取 | 一律走 `ctx.get()` 的受保护读取，任何一项缺失都不会抛错 |
| 降级可见 | 启动时 `probeCapabilities()` 探测 6 个关键接口，缺失即在日志点名，不静默失效 |
| 只读改动的失败面 | 所有写操作都有 try/catch，最坏情况是「这一项没生效」，而不是宿主起不来 |

已实测：`0.2.0-rc.1` ~ `0.3.x` 的全套接口（`workingDirectory.get/set`、`agents.list`、
`workspaceRegistry.attachSession/mutate`、`sessionPersistence.readStoredLog/resolveCurrentLog`、
`agent/created` 事件）在 0.3.0-rc.1 上逐项核对存在且签名一致。

## 已知边界

- ⏱ **改名瞬间不重启**：运行中的会话其沙箱根仍指向旧路径。在 `workspace-write` 模式下
  文件工具会失败（`danger-full-access` 不受影响）；重启后彻底干净。
- 🏷 **没有身份标记的目录**：无法安全识别，保持原样，不做猜测。
  如果在安装本插件**之前**改的名，需要先让插件为它建立标记。
- 💽 **跨盘符移动**：`C:` → `D:` 这类移动不满足「同级/邻层扫描」的前提，
  需要借助 `dsh-workspace-mover`。
- 📄 `.dsh-workspace-id` 会被写入工作区根部，建议加入项目 `.gitignore`。
- 🗂 迁移会留下 `.before-repair.bak` 备份（与日志同尺寸），确认无误后可删除。

## 常见问题

<details>
<summary><b>❓ 改名之后，当前对话还能继续吗？</b></summary>

能。会话的工作目录会在 2 秒内切到新位置，模型可以继续读文件、继续对话。
受影响的只有「沙箱根目录」这一项，它需要重启后才会指向新路径。
</details>

<details>
<summary><b>🧊 为什么不能连沙箱根目录一起热更新？</b></summary>

沙箱根取自会话日志里的 `header.cwd`，而这个 header 是**冻结对象**，
且会话运行期间宿主持有该文件的写入句柄。安全改写的唯一时机是启动阶段 ——
本插件正是这样做的。
</details>

<details>
<summary><b>🧩 侧边栏显示「未分类」怎么恢复？</b></summary>

重启一次即可，插件会自动调用官方 `attachSession()` 把会话挂回工作区，
不需要手动点「会话修复」。若仍有异常，检查
`~/.dsh/workspace-identity/reconcile-report.json` 里的 `skipped` 原因。
</details>

<details>
<summary><b>🚑 插件突然显示「异常 / 包不可用」怎么办？</b></summary>

几乎都是同一个原因：插件用 `link:` 装在了某个被改名的工作区里。
把插件目录移到工作区之外后重新 `link:` 安装即可。本插件的链接体检会在启动时
提前告警这类布局。
</details>

## 质量保证

```powershell
npm run check      # 文档防乱码 + 全部测试
```

| 套件 | 断言数 | 覆盖 |
| --- | --- | --- |
| `test/run.mjs` | 25 | 标记写入、改名找回、注册表重定向、幂等、清理 |
| `test/edge.mjs` | 60 | 边界与失败路径、链接体检、影子副本、会话重新归属、标记作用域 |
| `test/crash.mjs` | 6 | 未注入服务不抛错（启动崩溃回归） |
| `test/migrate.mjs` | 10 | 首帧改写、后续帧字节保留、备份、坏输入降级 |
| `test/dryrun.mjs` | 7 | 真实 `workspace.json` 副本干跑 |

真机验证（Windows 11 / DSH 0.2.2-rc.5）覆盖以下场景：会话使用途中改名、
未开会话时改名、改名后重启、跨父目录移动、旧路径失效确认、插件包可用性。

## 版本

最新版本与完整更新记录见 [CHANGELOG.md](./CHANGELOG.md) 与
[Releases](https://github.com/greenscallionfish/dsh-workspace-identity/releases)。

## License

[MIT](./LICENSE)
