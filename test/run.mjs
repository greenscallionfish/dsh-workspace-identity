/**
 * Self-test for dsh-workspace-identity.
 *
 * Covers: marker write, rename recovery, registry repoint, stable re-runs,
 * unknown-directory safety, sweep, and stale-record pruning.
 *
 *   node test/run.mjs
 */

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";

const normalize = (value) => String(value ?? "").replace(/[\\/]+/g, "/").replace(/\/+$/, "").toLowerCase();

const root = join(tmpdir(), `dsh-workspace-identity-test-${process.pid}`);
const home = join(root, "home");
process.env.DSH_HOME = home;

const { heal, sweep, pruneRecords, repointRegistry } = await import("../index.js");

rmSync(root, { recursive: true, force: true });
mkdirSync(join(root, "ws", "sub"), { recursive: true });
mkdirSync(join(home, "storages"), { recursive: true });
writeFileSync(join(root, "ws", "note.md"), "hello");

const WS_ID = "11111111-1111-1111-1111-111111111111";
const SESSION_ID = "session-self-test";
const registryPath = join(home, "storages", "workspace.json");
const writeRegistry = (path) =>
  writeFileSync(
    registryPath,
    `${JSON.stringify(
      {
        unit: { name: "workspace", version: 2 },
        global: { initialized: true, workspaceIds: [WS_ID] },
        tables: {
          workspaces: {
            [WS_ID]: {
              path,
              title: "self-test",
              sessionIds: [SESSION_ID],
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          },
        },
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
const readRegistryPath = () => JSON.parse(readFileSync(registryPath, "utf8")).tables.workspaces[WS_ID].path;

writeRegistry(join(root, "ws"));

let current = join(root, "ws");
const setCalls = [];
const ctx = {
  workingDirectory: {
    get: () => current,
    set: (_agent, path) => {
      setCalls.push(path);
      current = path;
    },
  },
};
const agent = { session: { id: SESSION_ID } };
ctx.agents = { list: () => [agent] };

const results = [];
const check = (label, ok, detail = "") => results.push({ label, ok, detail: ok ? "" : detail });

// 1. 正常目录
const first = await heal(ctx, agent);
const marker = join(root, "ws", ".dsh-workspace-id");
check("首次运行返回 null", first === null);
check("写入身份标记", existsSync(marker));
const id = existsSync(marker) ? readFileSync(marker, "utf8").trim() : "";
check("标记是 UUID", /^[0-9a-f-]{36}$/.test(id), id.slice(0, 8));
check("记录 path→id", readFileSync(join(home, "workspace-identity", "records.json"), "utf8").includes(id));
check("未调用 set", setCalls.length === 0);
check("注册表未被动过", readRegistryPath() === join(root, "ws"));

// 2. 外部改名
renameSync(join(root, "ws"), join(root, "ws_renamed"));
check("原路径已不存在", !existsSync(join(root, "ws")));

// 3. 自愈 + 注册表重定向
const healed = await heal(ctx, agent);
check("自愈返回结果对象", Boolean(healed && healed.to), JSON.stringify(healed));
check("指向新目录", String(healed?.to).endsWith("ws_renamed"));
check("调用了 workingDirectory.set", setCalls.length === 1 && setCalls[0].endsWith("ws_renamed"));
check("注册表已重定向", readRegistryPath().endsWith("ws_renamed"), readRegistryPath());
check("注册表标记为已同步", healed?.registry === true);

// 4. 稳定
const again = await heal(ctx, agent);
check("二次运行不再改动", again === null && setCalls.length === 1);

// 5. 陌生目录不误认
mkdirSync(join(root, "other"), { recursive: true });
current = join(root, "other-gone");
const stranger = await heal(ctx, agent);
check("无记录的目录不改动", stranger === null && setCalls.length === 1);

// 6. sweep
current = join(root, "ws_renamed");
setCalls.length = 0;
renameSync(join(root, "ws_renamed"), join(root, "ws_renamed_again"));
const repaired = await sweep(ctx, { depth: 2 });
check("sweep 返回修复记录", repaired.length === 1, JSON.stringify(repaired));
check("sweep 指向新目录", String(repaired[0]?.to).endsWith("ws_renamed_again"));
check("sweep 同步了注册表", readRegistryPath().endsWith("ws_renamed_again"));

// 7. sweep 正常时静默
setCalls.length = 0;
const quiet = await sweep(ctx, { depth: 2 });
check("目录正常时 sweep 静默", quiet.length === 0 && setCalls.length === 0);

// 8. 脏记录清理
const recordsFile = join(home, "workspace-identity", "records.json");
const records = JSON.parse(readFileSync(recordsFile, "utf8"));
records["Z:\\gone\\nowhere"] = "deadbeef-0000-0000-0000-000000000000";
writeFileSync(recordsFile, JSON.stringify(records, null, 2), "utf8");
const pruned = pruneRecords();
check("清理了失效记录", pruned.removed >= 1, `removed=${pruned.removed}`);
check("有效记录保留", Object.keys(pruned.records).some((p) => p.endsWith("ws_renamed_again")));

// 9. 注册表写入的安全性
check("重定向时留下了 .bak 备份", existsSync(`${registryPath}.bak`));
const backup = JSON.parse(readFileSync(`${registryPath}.bak`, "utf8"));
const backupPath = normalize(backup.tables.workspaces[WS_ID].path);
check("备份保留的是上一次的路径", backupPath.endsWith("ws_renamed") && !backupPath.endsWith("ws_renamed_again"), backupPath);

// 结构不符（未来 DSH 改格式）时不写坏文件
writeFileSync(registryPath, JSON.stringify({ unit: { name: "workspace", version: 2 } }), "utf8");
const beforeBroken = readFileSync(registryPath, "utf8");
const brokenWritten = repointRegistry(join(root, "ws_renamed_again"), join(root, "nope"));
check("结构不符时拒绝写入", brokenWritten === false);
check("结构不符时文件未被改动", readFileSync(registryPath, "utf8") === beforeBroken);

// 记录缺少必要字段时跳过
writeRegistry(join(root, "ws_renamed_again"));
const stateRaw = JSON.parse(readFileSync(registryPath, "utf8"));
stateRaw.tables.workspaces[WS_ID].title = undefined;
writeFileSync(registryPath, JSON.stringify(stateRaw, null, 2), "utf8");
const skipped = repointRegistry(join(root, "ws_renamed_again"), join(root, "elsewhere"));
check("字段不全的记录被跳过", skipped === false);

const passed = results.filter((r) => r.ok).length;
for (const r of results) {
  console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.label}${r.detail ? `  (${r.detail})` : ""}`);
}
console.log(`\n${passed}/${results.length} 通过`);
rmSync(root, { recursive: true, force: true });
process.exitCode = passed === results.length ? 0 : 1;
