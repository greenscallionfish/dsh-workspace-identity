/**
 * Byte-level session log migration: header rewrite + file move + verification.
 *
 *   node test/migrate.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { zstdCompressSync, zstdDecompressSync, constants } from "node:zlib";

const results = [];
const check = (label, ok, detail = "") => results.push({ label, ok, detail: ok ? "" : String(detail) });

const home = mkdtempSync(join(tmpdir(), "wi-mig-"));
process.env.DSH_HOME = home;
const mod = await import("../index.js");

const oldPath = join(home, "old-ws");
const newPath = join(home, "new-ws");
mkdirSync(oldPath, { recursive: true });
mkdirSync(newPath, { recursive: true });

// Build a two-frame zstd session log: header line + one event line.
const sessionId = "session-test-0001";
const header = { id: sessionId, cwd: oldPath, createdAt: new Date().toISOString() };
const frame0 = zstdCompressSync(Buffer.from(JSON.stringify(header) + "\n", "utf8"), {
  params: { [constants.ZSTD_c_checksumFlag]: 1 },
});
const frame1 = zstdCompressSync(Buffer.from(JSON.stringify({ seq: 0, type: "noop" }) + "\n", "utf8"), {
  params: { [constants.ZSTD_c_checksumFlag]: 1 },
});
const logPath = join(home, "sessions", mod.projectKey(oldPath), sessionId, "session.v4.jsonl.zstd");
mkdirSync(join(home, "sessions", mod.projectKey(oldPath), sessionId), { recursive: true });
writeFileSync(logPath, Buffer.concat([frame0, frame1]));

// 1. projectKey round-trip
check("projectKey 已知格式", mod.projectKey("D:\\dsh-token-gate") === "--D-dsh-token-gate--", mod.projectKey("D:\\dsh-token-gate"));
check("projectKey 中文编码", mod.projectKey("D:\\鱼缸计划Fish_Tank_Project") === "--D-~9C7C~7F38~8BA1~5212Fish_Tank_Project--");

// 2. migrate
const result = mod.migrateSessionLog(logPath, sessionId, newPath);
check("迁移成功", result.ok === true, result.reason);

const targetPath = join(home, "sessions", mod.projectKey(newPath), sessionId, "session.v4.jsonl.zstd");
check("新文件存在", existsSync(targetPath), targetPath);
check("旧文件已删除", !existsSync(logPath));
check("备份文件保留", existsSync(logPath + ".before-repair.bak"));

// 3. content preserved
const migratedBuf = readFileSync(targetPath);
const firstFrameText = zstdDecompressSync(migratedBuf).toString("utf8");
const migrated = JSON.parse(firstFrameText.split("\n")[0]);
check("header.cwd 已改写", migrated.cwd === newPath, migrated.cwd);
check("header 其它字段保留", migrated.id === sessionId);
// Node's zstdDecompressSync decodes only the first frame, so compare the event frame
// byte-for-byte against the source instead of re-decoding the whole artifact.
check("后续帧逐字节保留", migratedBuf.includes(frame1));

// 4. bad input degrades instead of throwing
const bad = mod.migrateSessionLog(join(home, "missing.zstd"), "x", newPath);
check("损坏/缺失输入不抛错", bad.ok === false && typeof bad.reason === "string");

rmSync(home, { recursive: true, force: true });
const passed = results.filter((r) => r.ok).length;
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.label}${r.detail ? `  (${r.detail})` : ""}`);
console.log(`\n${passed}/${results.length} 通过`);
process.exit(passed === results.length ? 0 : 1);
