# dsh-workspace-identity

> 工作区文件夹被**外部改名**后，让 DSH 会话继续可用，并尽量把系统里的路径记录一起修正。

## 它修什么（两处）

DSH 把会话绑到工作区时，路径存在 **三处独立记录**里：

| 记录 | 谁在用 | 本插件是否修 |
|---|---|---|
| 会话运行时 cwd（projection） | 模型读写文件 | ✅ **立即修**，这一轮继续可用 |
| `workspace.json` → `workspaces[].path` | **文件沙箱、侧边栏** | ✅ 自动改写，**DSH 重启后生效** |
| 会话日志头 `cwd` | 持久化归属、mover 体检 | ❌ 不动（留给 `dsh-workspace-mover`） |

所以：**改名后不用手动，会话立刻能用；沙箱要等下次重启**（因为运行时沙箱根目录不会热更新）。

## 为什么改名会让插件"包不可用"

`dsh plugin add link:<路径>` 是**路径依赖**的安装方式：profile 里只记下那个绝对路径。
如果插件目录落在某个工作区里，**工作区一改名，插件的包路径就失效**，DSH 显示「异常 / 包不可用」，
此时再怎么启用都没用。

**根治办法只有一个：把插件装在工作区之外。**

| 做法 | 是否受工作区改名影响 |
|---|---|
| `github:` / npm 安装（副本） | ❌ 不受影响 |
| `link:` 到固定目录（如 `D:/dsh-plugins/...`） | ❌ 不受影响 |
| `link:` 到工作区内的目录 | ⚠️ **改名必挂** |

本插件会在启动和轮询时做一次**链接体检**：凡是 `link:` 目标落在某个已注册工作区内的插件，
都会记录一条警告（`auditLinks: false` 可关闭）。

## 它怎么做

1. 启动时（以及每次轮询）**扫描 `workspace.json` 里的所有工作区**：
   路径失效的，用该路径记录过的 UUID 在同级目录里找到改名后的文件夹 → **在线改写注册表**
   （通过官方写通道 `entity.mutate`，内存与磁盘同时更新）。
2. 会话运行期间每 2 秒轮询活动会话（`ctx.agents.list()`），cwd 失效就切到新路径。
3. 会话创建的那一刻（`agent/created`）立即修复，抢在首轮目录校验之前。
4. **在旧路径上建立目录联接（junction）指向新目录**——这是让**运行中的会话**也恢复的关键：
   文件沙箱的根取自会话**日志头**的 `cwd`，该头在运行期间无法安全改写；
   有了联接，沙箱解析旧路径时会跟随到新位置，`pwsh` 与写文件立刻恢复。
5. 在每个已注册的工作区里写 `.dsh-workspace-id`（UUID），作为下次改名的依据
   （可用 `markAllWorkspaces: false` 关闭）。
6. 启动时清理指向已不存在目录的脏记录。

## 实测（2026-11-30 / 12-01）

| 场景 | 结果 |
|---|---|
| 副本目录改名 | ✅ 会话 cwd 自愈，无报错 |
| **真实工作区改名** | ✅ cwd 自愈、无报错；沙箱在**重启后**跟随新路径 |
| 不修的情况（0.2.x） | ❌ 沙箱/注册表仍指旧路径，需手动改 `workspace.json` + 重启 |

## 边界

- 会在工作区根目录写一个 `.dsh-workspace-id`（一行 UUID）。**它是本插件的身份标记，
  删掉会在下次运行时重新生成**；建议把它加进你仓库的 `.gitignore`（本仓库已加）。
- **不改写会话日志头**：`mover_list_sessions` 仍可能显示该会话路径失效；
  需要彻底整理时用 [`dsh-workspace-mover`](https://github.com/PianoPrince/dsh-workspace-mover) 的搬家向导
- 注册表写入是**尽力而为且安全优先**：先备份 `workspace.json.bak`，用临时文件原子替换；
  如果文件在我们读取后被别人改过，会放弃写入而不是覆盖。宿主运行中若回写了该文件，
  本次修改可能被覆盖，下次轮询会重试
- 沙箱根目录**不会热更新**，必须重启 DSH
- 改名后若在轮询间隔内立刻发消息，仍可能撞上校验（可调小 `pollIntervalMs`）

## 配置

```yaml
- id: workspace-identity
  name: 'dsh-workspace-identity'
  config:
    searchDepth: 2            # 向上找几层（默认 2）
    pollIntervalMs: 2000      # 轮询间隔（默认 2 秒，最小 500）
    repointRegistry: true     # 是否同步改写 workspace.json（默认 true）
```

## 安装

**推荐：装成副本，彻底不受路径影响**

```sh
dsh plugin --profile desktop add github:greenscallionfish/dsh-workspace-identity
```

**本地开发：从固定目录链接**

```powershell
dsh plugin --profile desktop add link:D:/dsh-plugins/dsh-workspace-identity
```

> ⚠️ **不要把插件仓库放在会被改名/移动的工作区里**。`link:` 是路径依赖的，
> 工作区一改名就会显示「包不可用」。本插件会在启动时检测到这种情况并记一条警告。
>
> ⚠️ 装完或升级后需要重启 DSH（宿主侧代码，热重载只换客户端 bundle）。

## 自测

```
node test/run.mjs     # 20 项：标记 / 改名找回 / 注册表重定向 / 稳定 / 不误认 / sweep / 清理
```

## 与已有方案的关系

| 方案 | 触发 | 覆盖范围 |
|---|---|---|
| [`dsh-workspace-mover`](https://github.com/PianoPrince/dsh-workspace-mover) | 手动点「搬家向导」/「会话修复」 | 完整（注册表 + 会话头 + 备份 + 回收站） |
| [`@reed-io/dsh-workspace-move`](https://github.com/ame-code/dsh-workspace-move) | 从其侧栏对话框移动 | 完整 |
| **本插件** | **全自动** | 运行时 cwd + 注册表；不碰会话头 |

## 许可

MIT
