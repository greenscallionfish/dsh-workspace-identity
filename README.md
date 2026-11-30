# dsh-workspace-identity

让 DSH 会话在**工作区文件夹被外部改名**（资源管理器里改名、`mv`、移动盘符）之后，仍能继续工作——
不需要点任何按钮。

## 它解决什么问题

DSH 用**路径字符串**把会话绑定到工作区：

- `~/.dsh/storages/workspace.json` 里 `workspaces[].path`
- 会话日志头里的 `cwd`

在 DSH 之外把文件夹改名后，下一轮运行会直接失败：

```
working-directory: directory does not exist: "D:\old";
the current working directory "D:\old" is also unavailable
```

## 它怎么做

1. 会话在**正常目录**下运行时，往工作区里写一个身份文件 `.dsh-workspace-id`（UUID），
   并在 `~/.dsh/workspace-identity/records.json` 记下 `路径 → UUID`
2. **每 2 秒轮询一次**所有活动会话（`ctx.agents.list()`），检查各自的目录是否还存在
3. 目录消失时，在旧路径的上级目录里寻找带相同 UUID 的文件夹（默认向上 2 层）
4. 命中就调用 `workingDirectory.set()` 把会话切到新路径 → 目录校验永远看不到失效路径

## 为什么是轮询，不是 `pre-step`

实测结论：**DSH 的目录校验（`@deepseek-ai/dsh-working-directory` 的 `ensure()`）在
`agent/pre-step` 之前执行**。挂在 `pre-step` 上自愈太晚——校验已经先跑过一轮了
（若会话头里的原始路径仍在，它会静默回退到那里；若原始路径也没了，就直接抛错）。

所以本插件在后台轮询，抢在"用户发下一条消息"之前把路径修好。

## 实测

把测试目录 `_healtest3` 改名成 `_healtest3_renamed` 之后：

- 8 秒内 `records.json` 出现新路径，UUID 与旧路径一致
- 会话的工作目录自动切换到新路径
- **全程没有出现 `directory does not exist`**，会话继续可用

自测：`node test/run.mjs` — **15 项通过**（标记写入 / 改名找回 / 稳定 / 不误认 / sweep 轮询 / 正常时静默）

## 边界

- **只修会话的 `cwd`**：不动文件夹、不改写会话日志、不碰工作区注册表
- 侧边栏那条工作区记录仍指向旧路径，需要在 DSH 里重新打开一次新路径
  （或配合 [`dsh-workspace-mover`](https://github.com/PianoPrince/dsh-workspace-mover) /
  [`@reed-io/dsh-workspace-move`](https://github.com/ame-code/dsh-workspace-move) 做正式迁移）
- 找不到同 UUID 的目录时不插手，保留 DSH 原本的报错
- 改名后若在轮询间隔内**立刻**发消息，仍有极小概率撞上校验（把 `pollIntervalMs` 调小可缩小窗口）
- 身份文件是普通文件，删掉会在下次运行时重新生成

## 配置

```yaml
- id: workspace-identity
  name: 'dsh-workspace-identity'
  config:
    searchDepth: 2          # 从旧路径往上找几层（默认 2）
    pollIntervalMs: 2000    # 轮询间隔（默认 2 秒，最小 500）
```

## 安装

**从本地目录链接**

```sh
dsh plugin --profile <profile> add link:<本目录绝对路径，用正斜杠>
```

Windows 上实际验证过的写法：

```powershell
dsh plugin --profile desktop add link:D:/mini_project/dsh-workspace-identity
```

**从 GitHub 安装**（仓库已公开后）

```sh
dsh plugin --profile <profile> add github:<用户名>/dsh-workspace-identity
```

**在 DSH 界面里装**：设置 → 插件 → 添加插件，填入上面任一 spec。

> ⚠️ **装完需要重启 DSH**。插件是宿主侧代码，热重载只换客户端 bundle。
> ⚠️ `github:` 方式要求仓库是 **Public**。

## 与已有方案的关系

| 方案 | 触发方式 |
|---|---|
| [`dsh-workspace-mover`](https://github.com/PianoPrince/dsh-workspace-mover) | 手动点「工作区搬家向导」/「会话修复」 |
| [`@reed-io/dsh-workspace-move`](https://github.com/ame-code/dsh-workspace-move) | 从其侧栏对话框移动 |
| **本插件** | **全自动**，改名后无需操作 |

## 许可

MIT
