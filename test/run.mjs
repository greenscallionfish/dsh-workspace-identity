/**
 * Self-test for dsh-workspace-identity.
 *
 * Runs entirely in a temp directory: writes an identity marker, renames the folder the
 * way Explorer would, and asserts that heal()/sweep() re-bind the session instead of
 * letting DSH fail with `working-directory: directory does not exist`.
 *
 *   node test/run.mjs
 */

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const root = join(tmpdir(), `dsh-workspace-identity-test-${process.pid}`);
process.env.DSH_HOME = join(root, "home");

const { heal, sweep } = await import("../index.js");

rmSync(root, { recursive: true, force: true });
mkdirSync(join(root, "ws", "sub"), { recursive: true });
writeFileSync(join(root, "ws", "note.md"), "hello");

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
const agent = { session: { id: "self-test" } };
ctx.agents = { list: () => [agent] };

const results = [];
const check = (label, ok, detail = "") => results.push({ label, ok, detail: ok ? "" : detail });

// 1. 目录正常：写标记、记路径、不改 cwd
const first = await heal(ctx, agent);
const marker = join(root, "ws", ".dsh-workspace-id");
check("首次运行返回 null（未改名）", first === null);
check("写入身份标记", existsSync(marker));
const id = existsSync(marker) ? readFileSync(marker, "utf8").trim() : "";
check("标记是 UUID", /^[0-9a-f-]{36}$/.test(id), id.slice(0, 8));
check(
  "记录了 path→id",
  readFileSync(join(root, "home", "workspace-identity", "records.json"), "utf8").includes(id),
);
check("未调用 set", setCalls.length === 0);

// 2. 外部改名（模拟资源管理器）
renameSync(join(root, "ws"), join(root, "ws_renamed"));
check("原路径已不存在", !existsSync(join(root, "ws")));

// 3. heal 找回
const healed = await heal(ctx, agent);
check("改名后自愈成功", typeof healed === "string" && healed.endsWith("ws_renamed"), String(healed));
check("调用了 workingDirectory.set", setCalls.length === 1 && setCalls[0].endsWith("ws_renamed"));
check("get 返回新路径", current.endsWith("ws_renamed"));

// 4. 稳定：再跑一次不应重复 set
const again = await heal(ctx, agent);
check("二次运行不再改动", again === null && setCalls.length === 1);

// 5. 陌生目录不误认
mkdirSync(join(root, "other"), { recursive: true });
current = join(root, "other-gone");
const stranger = await heal(ctx, agent);
check("无记录的目录不改动", stranger === null && setCalls.length === 1);

// 6. sweep 覆盖所有 live agent（轮询路径）
current = join(root, "ws_renamed");
setCalls.length = 0;
renameSync(join(root, "ws_renamed"), join(root, "ws_renamed_again"));
const repaired = await sweep(ctx, { depth: 2 });
check("sweep 返回修复记录", repaired.length === 1, JSON.stringify(repaired));
check("sweep 指向新目录", repaired[0]?.path?.endsWith("ws_renamed_again"));
check("sweep 调用了 set", setCalls.length === 1);

// 7. sweep 在目录正常时什么都不做
setCalls.length = 0;
const quiet = await sweep(ctx, { depth: 2 });
check("目录正常时 sweep 静默", quiet.length === 0 && setCalls.length === 0);

const passed = results.filter((r) => r.ok).length;
for (const r of results) {
  console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.label}${r.detail ? `  (${r.detail})` : ""}`);
}
console.log(`\n${passed}/${results.length} 通过`);
rmSync(root, { recursive: true, force: true });
process.exitCode = passed === results.length ? 0 : 1;
