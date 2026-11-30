# dsh-workspace-identity

> ⚠️ **先读这段**：本插件只修复**运行中会话的 cwd**，让"改名后的这一轮"不报错。
> 它**不更新**沙箱根目录、**不改写**会话日志头、**不修改**工作区注册表。
> 真要正式搬家/改名，请用 [`dsh-workspace-mover`](https://github.com/PianoPrince/dsh-workspace-mover) 的搬家向导。

## 它做什么

DSH 用路径字符串把会话绑定到工作区。在 DSH 之外把工作区文件夹改名后，会话的目录会失效。
本插件给每个工作区一个身份文件（`.dsh-workspace-id`，UUID），每 2 秒轮询活动会话，
目录消失时按 UUID 在上级目录里找到新路径，并调用 `workingDirectory.set()` 把会话切过去。

结果：**改名之后的那一轮不会报 `working-directory: directory does not exist`**。

## 实测（2026-11-30，真实工作区改名）

把真实工作区 `D:\mini_project` 改名成 `D:\dsh-token-gate`：

| 检查项 | 结果 |
|---|---|
| 会话 cwd 自动切换 | ✅ `working directory changed ... → D:\dsh-token-gate` |
| 那一轮是否报错 | ✅ 没有，消息正常送达 |
| **沙箱根目录** | ❌ 仍是 `D:\mini_project` → 所有 shell 命令、文件写入被拒（`ENOENT realpath`） |
| **会话日志头 `cwd`** | ❌ 仍是旧路径 → `mover_list_sessions` 把会话标为 `orphaned`，**重启后仍会失效** |
| **其他插件** | ❌ 依赖绝对路径的插件会坏（实测 token-gate 因此加载失败） |

**结论**：这是"**止血**"，不是"**治愈**"。它把"立刻报错"推迟成"重启才报错"，同时系统其余部分
仍指向旧路径。正式改名请用 mover 的向导（它改注册表 + 重写会话头，是完整方案）。

## 它怎么做

1. 会话在正常目录运行时，往工作区写 `.dsh-workspace-id`（UUID），
   并在 `~/.dsh/workspace-identity/records.json` 记录 `路径 → UUID`
2. 每 2 秒轮询一次活动会话（`ctx.agents.list()`）
3. 目录消失时，在旧路径的上级目录里找带相同 UUID 的文件夹（默认向上 2 层）
4. 命中则调用 `workingDirectory.set()` 把会话切到新路径

## 为什么是轮询，不是 `pre-step`

实测：DSH 的目录校验（`@deepseek-ai/dsh-working-directory` 的 `ensure()`）在
`agent/pre-step` **之前**执行。挂在 pre-step 上自愈太晚，拦不住报错。

## 边界

- 只修会话的 `cwd`；**不动**沙箱策略、会话日志头、工作区注册表
- 侧边栏那条工作区记录仍指向旧路径
- 改名后若在轮询间隔内**立刻**发消息，仍有极小概率撞上校验（可调小 `pollIntervalMs`）
- 找不到同 UUID 的目录时不插手，保留 DSH 原本的报错

## 配置

```yaml
- id: workspace-identity
  name: 'dsh-workspace-identity'
  config:
    searchDepth: 2          # 从旧路径往上找几层（默认 2）
    pollIntervalMs: 2000    # 轮询间隔（默认 2 秒，最小 500）
```

## 安装

```powershell
dsh plugin --profile desktop add link:D:/mini_project/dsh-workspace-identity
# 或仓库公开后
dsh plugin --profile desktop add github:greenscallionfish/dsh-workspace-identity
```

⚠️ 装完需重启 DSH；`github:` 要求仓库是 Public。

## 与已有方案的关系

| 方案 | 触发方式 | 完整性 |
|---|---|---|
| [`dsh-workspace-mover`](https://github.com/PianoPrince/dsh-workspace-mover) | 手动点「工作区搬家向导」/「会话修复」 | **完整**（注册表 + 会话头 + 备份 + 回收站） |
| [`@reed-io/dsh-workspace-move`](https://github.com/ame-code/dsh-workspace-move) | 从其侧栏对话框移动 | 完整（改写会话头 + 注册表） |
| **本插件** | 全自动 | **仅运行时 cwd**，其余仍失效 |

## 自测

```
node test/run.mjs     # 15 项：标记写入 / 改名找回 / 稳定 / 不误认 / sweep
```

## 许可

MIT
