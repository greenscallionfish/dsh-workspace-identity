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

```sh
dsh plugin --profile <profile> add link:<本目录>
```

或在 DSH 的插件管理里添加本地目录。

## 许可

MIT
