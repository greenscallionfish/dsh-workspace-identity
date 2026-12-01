# 更新记录

## [0.5.0] — 2026-12-01

### Fixed

- **改文件 ≠ 改内存**：宿主启动时把 `workspace.json` 读进内存，插件改文件后宿主仍用旧路径，
  下次写入还会把文件覆盖回去。现在通过官方写入通道 `entity.mutate` **在线重定向**
  ——实测：**不重启 DSH，`mover_list_sessions` 里的路径立即变成新值**。
- **`pruneRecords` 误删唯一线索**：它会把"目录不存在"的记录删掉，而那些正是找回改名后
  文件夹的唯一依据。现在凡是工作区仍指向的路径一律保留。
- **`inject` 缺 `workspaceRegistry`**：此前访问该服务为 `undefined`，在线重定向静默失效
  （表现为"插件没报错但什么也没做"）。已补上，并加 `ctx.get` 兜底。
- 扫描以**运行中的注册表**为准（而非文件），能发现"文件已是新路径、内存还是旧的"这种不一致，
  并按工作区 id 协调。

### Verified

- 真机实测：`D:\dsh-codex-behaviourial-intelligence`（typo）→
  `D:\dsh-codex-behavioural-intelligence`，**未重启**，宿主内存里的路径已更新。
- 测试 70 项全过（25 + 38 + 7），新增在线重定向 / 缺少 mutate 回退 / 文件内存不一致协调。

## [0.4.0] — 2026-12-01

### Added

- **注册表级自愈（无需活动会话）**：启动时遍历 `workspace.json` 里的每个工作区，
  路径失效的用历史 UUID 在同级目录中找到改名后的文件夹并**直接改写注册表**。
  这补上了 0.3.0 的盲点——之前只遍历活动会话，改名时若没开会话就完全不会触发。
- **`agent/created` 即时修复**：会话创建那一刻就修正 cwd，抢在首轮目录校验之前。
- **为所有已注册工作区补写身份标记**（`markAllWorkspaces`，默认开启）：
  保证未来任何一次改名都有据可查；设 `false` 可关闭。
- 新增 `sweepRegistry()` 导出。

### Verified

- 边界测试扩到 33 项：无活动会话也能修复注册表、无 UUID 记录时不猜测、
  `mark:false` 不写标记、补标记、备份生成。

## [0.3.0] — 2026-12-01

### Security / Safety

- **注册表写入改为原子操作**：先写临时文件再 `rename`，并在写入前保留 `workspace.json.bak`。
  以前直接覆盖写，一旦中途崩溃会让**所有工作区记录**损坏。
- **写入前校验结构与并发**：只处理 `tables.workspaces` 存在、且记录含字符串 `path`/`title` 的文件；
  若文件在我们读取后被别人改过（宿主或 `dsh-workspace-mover`），放弃本次写入而不是覆盖。

### Added

- **同步改写工作区注册表**：自愈时除了切会话 cwd，还会把 `workspace.json` 里对应工作区的
  `path` 改成新路径（只改属于该会话的记录），使文件沙箱在**下次重启**后跟随新位置。
- **启动清理脏记录**：`records.json` 里指向已不存在目录的条目会被丢弃。
- **安装陷阱自检**：如果插件自身目录位于当前工作区内（`link:` 安装的典型隐患），
  启动时记一条警告，提示改用固定目录或 `github:` 安装。
- 配置项 `repointRegistry`（默认开启）。

### Verified

- 真实工作区改名：cwd 自愈无报错；注册表在重启后生效（此前需手动改文件 + 重启）。
- 自测扩到 20 项（含注册表重定向与脏记录清理）。

## [0.2.1] — 2026-11-30

### Changed

- 按真实工作区改名实测结果修正能力边界：明确"仅修运行时 cwd"，正式改名建议用
  `dsh-workspace-mover`。README 顶部加警示与实测表格。

## [0.2.0] — 2026-11-30

### Changed

- **改为主动轮询自愈**。实测发现 DSH 的目录校验（`working-directory.ensure()`）在
  `agent/pre-step` 之前执行，挂在 pre-step 上太晚，拦不住报错。现在每 2 秒扫描一次
  活动会话（`ctx.agents.list()`），在用户发下一条消息之前就把会话路径修正。
- 新增配置项 `pollIntervalMs`（默认 2000，最小 500）。

### Added

- `sweep()` 导出：对所有活动会话执行一次自愈，返回修复记录。
- 自测扩展到 15 项，覆盖 sweep 的修复与静默路径。

### Verified

- 真实环境：把测试目录改名后 8 秒内自愈，会话工作目录切到新路径，全程无
  `working-directory: directory does not exist` 报错。

## [0.1.0] — 2026-11-30

### Added

- 首次版本：身份标记（`.dsh-workspace-id`）+ 路径记录（`~/.dsh/workspace-identity/records.json`）。
- 目录失效时按 UUID 在上级目录找回新路径，并调用 `workingDirectory.set()` 切换会话。
- 11 项自测。
