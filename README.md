# dsh-workspace-identity

让 DSH 会话在**工作区文件夹被外部改名**（资源管理器里改名、移动盘符）之后，仍能继续工作。

## 它解决什么问题

DSH 用**路径字符串**把会话绑定到工作区：

- `~/.dsh/storages/workspace.json` 里 `workspaces[].path`
- 会话日志头里的 `cwd`

在资源管理器里把文件夹改名后，这两处都指向一个不存在的目录，下一轮运行会直接失败：

```
working-directory: directory does not exist: "D:\old"; the current working directory "D:\old" is also unavailable
```

## 它怎么做

1. 会话在**正常目录**下运行时，往工作区里写一个身份文件 `.dsh-workspace-id`（UUID），
   并在 `~/.dsh/workspace-identity/records.json` 记下 `路径 → UUID`。
2. 每轮开始前（`agent/pre-step`）检查会话目录是否存在。
3. 目录没了就去**旧路径的上级目录**里找带相同 UUID 的文件夹（默认向上找 2 层）。
4. 找到就调用 `workingDirectory.set()` 把会话切到新路径，这一轮照常进行。

## 边界

- **不做**：移动文件夹、改写会话日志、修改工作区注册表。它只修复运行中会话的 cwd。
- 侧边栏里那条工作区记录仍指向旧路径，需要你在 DSH 里重新打开一次新路径（或直接用
  [`@reed-io/dsh-workspace-move`](https://www.npmjs.com/package/@reed-io/dsh-workspace-move) 来移动）。
- 找不到同 UUID 的目录时不插手，保留 DSH 原本的报错。
- 身份文件是普通文件，可以加隐藏属性；不想要就删掉，下次运行会重新生成。

## 配置

```yaml
- id: workspace-identity
  name: 'dsh-workspace-identity'
  config:
    searchDepth: 2      # 从旧路径往上找几层（默认 2）
```

## 安装

**方式一：从本地目录链接**（开发/自用最方便）

```sh
dsh plugin --profile <profile> add link:<本目录绝对路径，用正斜杠>
```

例如 Windows 上实际用过的写法：

```powershell
dsh plugin --profile desktop add link:D:/mini_project/dsh-workspace-identity
```

**方式二：从 GitHub 安装**（仓库已公开后）

```sh
dsh plugin --profile <profile> add github:<用户名>/dsh-workspace-identity
```

**方式三：在 DSH 界面里装**
设置 → 插件 → 添加插件，填入上面任一 spec。

> ⚠️ **装完需要重启 DSH**。插件是宿主侧代码，热重载只换客户端 bundle；首次安装或升级后
> 都要重启一次才会加载新的 `index.js`。
>
> ⚠️ `github:` 方式要求仓库是 **Public**（私有仓库需要凭据，容易失败）。
>
> `<profile>` 是本机 profile 名，Windows 桌面版一般为 `desktop`，可用
> `dsh plugin --profile desktop --help` 确认。

## 安装后验证

1. 在任意工作区里正常对话一轮 → 工作区根目录会出现 `.dsh-workspace-id`
2. `~/.dsh/workspace-identity/records.json` 里应出现 `"<路径>": "<UUID>"`
3. 把该文件夹改名后继续对话 → 不再报 `working-directory: directory does not exist`

## 许可

MIT
