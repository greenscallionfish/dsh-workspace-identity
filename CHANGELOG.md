# 更新记录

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
