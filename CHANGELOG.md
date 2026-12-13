# 更新记录

## [1.1.0] — 2026-12-13

### Added

- **`workspace_identity_status` 只读工具**：DSH 升级后，用户可以让 agent 直接调用它，
  得到一句话结论（正常 / 降级）以及缺失的接口清单、记录数与文件路径。
  以前降级告警只写进宿主日志，**普通用户在界面里看不到**——这是最实际的一个可用性缺口。
- 告警文案改为指路：降级时提示「可让 agent 调用 workspace_identity_status 查看详情」。

### Changed

- `defineTool` 通过 `@deepseek-ai/dsh-tools` 动态解析，找不到就跳过工具注册（不影响其它功能）；
  注册失败只记一次警告。

### Verified

- `test/compat.mjs` 扩到 32 项：状态对象字段、缺接口时 degraded=true、工具注册成功/失败路径、
  处理器返回值。全套 identity 断言 140 项。

## [1.0.2] — 2026-12-13

### Fixed

- **结构变化不再静默失效**：以前 `workspace.json` 里没有 `tables.workspaces` 时，`sweepRegistry`
  直接 `return []`——插件加载正常、什么都不做、**一句提示都没有**。这是最难排查的一类故障。
  现在会打一条告警：「workspace.json 里没有 tables.workspaces（DSH 可能改了存储格式）——
  自动改名修复已停用，其余功能不受影响」。
- 读不出 `workspace.json`（权限或 JSON 损坏）同样告警，不再静默暂停。
- 告警做模块级去重，每 2 秒一次的轮询不会刷屏。

### Verified

- `test/compat.mjs` 扩到 23 项：结构不认识时不抛错、不改动注册表、给出告警、同类告警只打一次。
- 全套检查（`npm run check`）退出码 0，identity 共 131 项断言。

## [1.0.1] — 2026-12-13

### Fixed

- **zlib 改为惰性加载**：插件以前在模块顶层 `import { zstdCompressSync } from 'node:zlib'`。
  zstd 是 Node 22.15+ 才有的 API，若宿主用的是更老的 Node，**import 阶段就会抛错**，
  而这会直接变成宿主加载失败。现在改用 `createRequire` 在真正迁移日志时才读取词表，
  拿不到就抛出一条可读错误，由 `migrateSessionLog` 捕获记为「跳过」——插件照常运行。

### Verified

- `test/migrate.mjs` 10/10、`test/compat.mjs` 19/19、`npm run check` 退出码 0。
- 插件在 DSH 0.3.0-rc.1 上已启用并实际执行了启动扫描（`reconcile-report.json` 被写入）。

## [1.0.0] — 2026-12-13

### Changed — 版本兼容策略（针对 DSH 0.3.0-rc.1 无法加载的问题）

- **根因**：`engines.dsh` 写成 `>=0.2.0-rc.1 <0.3.0-0`，上界把 0.3.0 的所有预发布也排除了，
  于是 DSH 0.3.0-rc.1 直接判定 `incompatible-version` 并停用插件——代码本身并没有坏。
- **声明改为单向下界** `>=0.2.0-rc.1`：不再有任何上界，未来 0.4 / 1.x 也不会被拒。
- **不再硬依赖服务**：`inject` 由 `[workingDirectory, agents, workspaceRegistry]` 改为 `[]`。
  以前任一服务改名就会让整个插件停摆；现在通过 `service(ctx, name)` 受保护读取，
  缺什么只影响对应功能。
- **降级可观测**：新增 `probeCapabilities()`，启动时探测 6 个关键接口，
  缺失即在日志点名（「插件已进入降级模式」），不再静默失效。

### Verified

- 逐项核对 0.3.0-rc.1 源码：`workingDirectory.get/set/ensure`、`agents.list`、
  `workspaceRegistry.attachSession/mutate/candidateMatches`、
  `sessionPersistence.readStoredLog/resolveCurrentLog/persistBatch`、`agent/created`
  全部存在且签名一致。
- 新增 `test/compat.mjs`（19 项）：引擎范围接受 0.2.0-rc.1 ～ 1.0.0 且拒绝 0.1.9；
  inject 为空；无直接服务访问；能力探测在敌对上下文不抛错；`apply()` 在空上下文不抛错。
- 全套 127 项测试通过（25 + 60 + 6 + 10 + 19 + 7）。

## [0.9.2] — 2026-12-02

### Fixed

- **给任意目录打身份标记**（真 bug）：heal() 只要会话的 cwd 存在就无条件写
  .dsh-workspace-id 并记账，**没有检查它是否为注册工作区**。后果是：任何被当成
  工作目录使用过的普通文件夹都会被打上标记，而标记让目录存在、目录又让记录存活，
  形成永不消失的空壳（实测在 D:\\mini_project、D:\\dsh-workspace 各出现一次）。
  现在只有 egisteredPaths() 里的路径才会被打标记。
- 边界测试扩到 60 项（未注册目录不写标记/不进记录、已注册目录照常写入）。

## [0.9.1] — 2026-12-01

## [0.9.1] — 2026-12-01

### Fixed

- **会话日志迁移改用字节级重写**：0.9.0 用 `persistence.persistBatch()` 重建日志，但该接口
  只服务于"新建会话"，对已有会话会失败，导致重启后会话头依旧指向旧路径。
  现在按 mover 同款做法：解析 zstd 帧 → 只重压**首帧**（header 行）→ 其余帧**逐字节保留** →
  写入新项目目录 → **回读校验** → 删除旧文件；全过程先备份。
- **项目目录名编码**（`projectKey`）：`D:\a b` → `--D-a~0020b--`，非 ASCII 按 `~XXXX` 转义，
  已用真实目录名逐条核对（含中文、空格、下划线）。
- 新增迁移往返测试 `test/migrate.mjs`（10 项）：首帧改写、后续帧字节保留、备份、
  旧文件删除、坏输入降级。
- 每次启动的修复结果写入 `~/.dsh/workspace-identity/reconcile-report.json`，便于诊断。

## [0.9.0] — 2026-12-01

### Fixed

- **改名后会话被移出工作区就再也修不回来**：0.7/0.8 的启动修复只遍历注册表里的
  `sessionIds`，而改名恰恰会把它清空 → 会话永远看不见。现在改为**直接扫描会话日志目录**
  （`sessions/*/*/session.*.jsonl.zstd`，用 `node:zlib` 的 zstd 解首帧读 header）。
- 新增**改名映射** `renames.json`：每次重定向都记下「旧路径 → 新路径」，
  启动时用它把孤儿会话的旧 cwd 映射到新位置。
- **正在运行的会话绝不改写**（宿主持有 append 句柄，双写会分裂日志）：
  插件热重载时会跳过活动会话，启动时没有 agent，天然安全。

## [0.8.1] — 2026-12-01

### Fixed

- 会话归属改用官方 entity.attachSession(sessionId)：宿主会用**磁盘上的会话头**做校验
  （candidateMatches 只看 sessionPaths 记忆表），裸改 sessionIds 会被过滤掉，等于没挂。
- 启动时改写会话头成功后，立即 ttachSession 把会话挂回工作区——**重启后不用再点「会话修复」**。

### 说明

- 归属校验依赖会话头，而运行中的会话头无法安全改写，因此**归类生效点在重启之后**；
  这一点由宿主的安全设计决定，插件侧无法绕过。

## [0.8.0] — 2026-12-01

## [0.8.0] — 2026-12-01

### Added

- **会话自动重新归属（classifySessions）**：改名后宿主会按会话日志头的 cwd 重算归属，
  旧路径消失 → 会话被摘出工作区 → 侧边栏显示「未分类」。现在每轮轮询都会把
  cwd 与某个工作区路径一致的会话 id 写回该工作区的 sessionIds，**无需重启立即恢复分类**。
- 边界测试扩到 56 项（挂回、已归属不重复写）。

## [0.7.1] — 2026-12-01

## [0.7.1] — 2026-12-01

### Fixed — 严重：0.7.0 会导致 DSH 无法启动

- **崩溃原因**：`reconcileSessionHeaders()` 直接读取 `ctx.sessionPersistence`，但它没有写进
  `inject`。Cordis 对这种访问会**同步抛错**（`cannot get property "sessionPersistence" without inject`），
  而这个调用发生在 `ctx.effect` 回调里 → 异常冒到宿主 → `dsh: fatal load failure` → 应用起不来。
- **修复**：
  1. 一律通过 `ctx.get(name)` 探测可选服务（Cordis 官方的安全访问方式，mover 的 `peekService` 同款），
     try/catch 兜底，不再直接读属性。
  2. `reconcileSessionHeaders` 整体包 try/catch，任何异常都降级为空结果。
  3. `apply()` 里的 `ctx.effect` / `ctx.on` 注册都套上 `safe()`，**注册期异常绝不会再冒到宿主**。
- **回归测试** `test/crash.mjs`（6 项）：构造一个"未注入即抛错"的敌对 Cordis 上下文，
  验证 `apply()` 不抛错、会话头修复降级、核心 helper 安全。已纳入 `npm test`。

### 教训

启动时跑的异步补偿逻辑，**永远不能假设服务一定可读**；宁可这次不修，也不能让宿主起不来。

## [0.7.0] — 2026-12-01

### Changed

- **默认不再创建旧路径联接**。上一版用 junction 让运行中的会话恢复，但那等于"两个路径指向
  同一目录"，属于用户明确拒绝的歧义来源。
- **新增启动时会话头修复（`reconcileSessionHeaders`）**：DSH 启动时（此时没有会话在写），
  把日志头里仍指向已消失目录的 `cwd` 改写成工作区当前路径。
  走官方持久化通道 `persistBatch`（临时文件 + fsync + 发布），**改写前备份、改写后回读校验**，
  校验失败就保留旧文件并跳过。
- 沙箱根取自会话头，因此**会话头修好后沙箱根随之正确**，重建后无需重启、也不会再有旧路径。

### 边界（重要）

- 会话头修复**只在启动时做**：运行期间改写会话日志会与宿主的 append 句柄交错，可能损坏历史，
  这一条不会为了自动化而妥协。
- 因此「使用途中改名」的当下，文件工具仍会因旧路径失效而不可用；**重启一次**后彻底干净：
  注册表、会话头、沙箱根全部指向新路径，旧路径永久失效。

### Tests

- 53 项边界测试：默认不建联接（旧路径保持失效）、联接仅在显式开启时创建。

## [0.6.0] — 2026-12-01

### Fixed

- **运行中会话改名后沙箱失效**（本次核心修复）。沙箱根取自**会话日志头** `session.header.cwd`：
  ```ts
  private sessionWorkspaceRoot(session) { return session?.header.cwd ?? this.workspaceRoot }
  ```
  这个头在会话运行期间**无法安全改写**（宿主持有 append 句柄与目录写锁，强改会损坏历史）。
  于是改名后 `pwsh`/写文件全部因 `ENOENT realpath 旧路径` 失败——插件看着"没用"。

  现在的做法：在**旧路径上创建目录联接（junction）**指向新目录。
  沙箱解析旧路径时会跟随到新位置，**运行中的会话立刻恢复**，无需重启、无需新开会话。
  实测：通过旧路径读写都会落到新目录。

### Added

- 配置项 `createJunction`（默认开启）。仅 Windows；旧路径已被占用时不覆盖。
- 边界测试扩到 52 项（联接建立、经旧路径读文件、结果标记）。

### Notes

- 联接会一直存在，指向当前真实目录。若你以后想在那个路径放新东西，先删除这个联接
  （资源管理器里显示为带箭头的文件夹，直接删除即可，不会删掉目标内容）。

## [0.5.3] — 2026-12-01

### Added

- **跨目录移动也能找回**：以前只在「旧路径的上级目录」里找同名兄弟目录；现在还会向其**下一层**
  子目录查找（上限 300 个，避免大目录拖慢轮询）。因此 `D:\a\ws` → `D:\b\ws-renamed`
  这种「改名又挪窝」也能识别。
- 边界测试扩到 49 项（跨父目录移动、无标记同名目录不误认）。

## [0.5.2] — 2026-12-01

### Added

- **影子副本检测**：工作区里若放着与某个 link 插件同名的 package.json，但链接指向别处，
  会明确告警「改副本不会生效，也不会提示」——这正是最容易被忽略的静默失效：
  你以为改了代码，实际运行的是另一份。
- 边界测试扩到 47 项（影子副本、链接指向工作区本身不算影子）。

## [0.5.1] — 2026-12-01

### Added

- **链接体检（`auditLinks`）**：启动时与每次轮询扫描所有 profile 的 `link:` 依赖，
  凡是**目标落在某个工作区内**的插件都会告警——那正是"工作区一改名，插件就显示包不可用"的根因。
  可用 `auditLinks: false` 关闭。
- 导出 `auditLinks()`，边界测试扩到 43 项（工作区内/外、npm 依赖不误报、零告警场景）。

### Docs

- README 增加"为什么改名会让插件包不可用"与"把插件装在工作区之外"的说明。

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
