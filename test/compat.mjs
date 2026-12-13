/**
 * 版本兼容性回归测试。
 *
 * 用户的要求是：插件**不能因为 DSH 升版本就被判定不兼容而停用**。
 * 这里锁定三件事：
 *   1. engines.dsh 必须接受当前与未来版本（0.2.x / 0.3.x / 0.4.x / 1.x）
 *   2. 不再声明任何必需服务（inject 为空），缺服务时只降级不注销
 *   3. probeCapabilities() 能准确报出缺失接口，且绝不抛错
 *
 *   node test/compat.mjs
 */
import fs from "node:fs";

const results = [];
const check = (label, ok, detail = "") => results.push({ label, ok, detail: ok ? "" : String(detail) });

/* ── 极简 SemVer 比较（只用于 >= 下界判定）── */
const parse = (v) => {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(v.trim());
  if (!m) return null;
  return { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] ? m[4].split(".") : [] };
};
const cmp = (a, b) => {
  for (const k of ["major", "minor", "patch"]) if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1;
  if (!a.pre.length && !b.pre.length) return 0;
  if (!a.pre.length) return 1; // 正式版 > 预发布
  if (!b.pre.length) return -1;
  const len = Math.max(a.pre.length, b.pre.length);
  for (let i = 0; i < len; i++) {
    const x = a.pre[i];
    const y = b.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) {
      if (+x !== +y) return +x < +y ? -1 : 1;
    } else if (nx !== ny) {
      return nx ? -1 : 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
};
const satisfiesLowerBound = (range, version) => {
  const m = /^>=\s*(\S+)$/.exec(range.trim());
  if (!m) return false;
  const floor = parse(m[1]);
  const v = parse(version);
  if (!floor || !v) return false;
  return cmp(v, floor) >= 0;
};

const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
const range = pkg.engines?.dsh;

check("engines.dsh 存在", typeof range === "string", String(range));
check("engines.dsh 是单向下界（无上界锁死）", /^>=\s*\S+$/.test(String(range).trim()), String(range));

const versions = ["0.2.0-rc.1", "0.2.2-rc.5", "0.3.0-rc.1", "0.3.0", "0.3.7", "0.4.0-rc.1", "0.4.2", "1.0.0"];
for (const v of versions) {
  check(`接受 ${v}`, satisfiesLowerBound(range, v), range);
}
check("拒绝 0.1.9（低于下界）", !satisfiesLowerBound(range, "0.1.9"), range);

/* ── 无必需服务 ── */
const source = fs.readFileSync("index.js", "utf8");
const injectLine = /export const inject\s*=\s*(\[[^\]]*\])/.exec(source)?.[1] ?? "(缺失)";
check("inject 为空数组（不硬依赖任何服务）", injectLine === "[]", injectLine);
check("不再直接访问 ctx.workingDirectory", !/ctx\.workingDirectory/.test(source));
check("不再直接访问 ctx.agents", !/ctx\.agents/.test(source));

/* ── 能力探测：缺接口只报告，不抛错 ── */
const mod = await import("../index.js");

const broken = {
  get() {
    throw new Error('cannot get property "workingDirectory" without inject');
  },
  logger: { warn() {} },
};
let broke = null;
let probe = null;
try {
  probe = mod.probeCapabilities(broken);
} catch (error) {
  broke = error;
}
check("能力探测在敌对上下文下不抛错", broke === null, broke?.message);
check("探出全部 6 个缺失接口", probe?.missing?.length === 6, JSON.stringify(probe?.missing));
check("缺失时 ok=false", probe?.ok === false);

const complete = {
  get: (name) =>
    ({
      workingDirectory: { get() {}, set() {} },
      agents: { list: () => [] },
      workspaceRegistry: { list: () => [] },
      sessionPersistence: { readStoredLog() {}, resolveCurrentLog() {} },
    })[name],
};
check("接口齐全时 ok=true", mod.probeCapabilities(complete).ok === true);

/* ── apply() 在完全空上下文下也必须不抛错 ── */
const empty = {
  get: () => undefined,
  logger: { info() {}, warn() {} },
  effect: (fn) => {
    fn();
    return () => {};
  },
  on: () => () => {},
  tools: { register: () => () => {} },
};
let applyError = null;
try {
  mod.apply(empty, {});
} catch (error) {
  applyError = error;
}
check("apply() 在空上下文下不抛错", applyError === null, applyError?.message);

/* ── 结构不认识时必须告警，而不是静默失效 ── */
{
  const os = await import("node:os");
  const fsx = await import("node:fs");
  const path = await import("node:path");
  const home = fsx.mkdtempSync(path.join(os.tmpdir(), "wi-shape-"));
  process.env.DSH_HOME = home;
  const dir = path.join(home, "storages");
  fsx.mkdirSync(dir, { recursive: true });
  // 一个「结构变了」的注册表：没有 tables.workspaces
  fsx.writeFileSync(path.join(dir, "workspace.json"), JSON.stringify({ schema: 99, data: {} }), "utf8");

  const warnings = [];
  const shapeCtx = { logger: { warn: (m) => warnings.push(m), info() {} } };
  let shapeError = null;
  let swept = null;
  try {
    swept = await mod.sweepRegistry(shapeCtx, { depth: 1 });
  } catch (error) {
    shapeError = error;
  }
  check("结构不认识时不抛错", shapeError === null, shapeError?.message);
  check("结构不认识时不动注册表（返回空）", Array.isArray(swept) && swept.length === 0);
  check(
    "结构不认识时给出告警",
    warnings.some((w) => String(w).includes("存储格式")),
    JSON.stringify(warnings),
  );

  // 第二次调用不应重复刷屏
  const before = warnings.length;
  await mod.sweepRegistry(shapeCtx, { depth: 1 });
  check("同类告警只打一次", warnings.length === before, `${before} → ${warnings.length}`);

  fsx.rmSync(home, { recursive: true, force: true });
}

/* ── 用户可查询的状态入口 ── */
{
  const healthyCtx = {
    get: (name) =>
      ({
        workingDirectory: { get() {}, set() {} },
        agents: { list: () => [] },
        workspaceRegistry: { list: () => [] },
        sessionPersistence: { readStoredLog() {}, resolveCurrentLog() {} },
      })[name],
  };
  const status = mod.buildStatus(healthyCtx);
  check("状态：接口齐全时 healthy=true", status.healthy === true, JSON.stringify(status).slice(0, 120));
  check("状态：给出机器可读字段", typeof status.records === "number" && typeof status.paths?.records === "string", JSON.stringify(status.paths));

  const brokenStatus = mod.buildStatus({ get: () => undefined });
  check("状态：缺接口时 degraded=true", brokenStatus.degraded === true);
  check("状态：列出缺失项", brokenStatus.missing.length === 6, JSON.stringify(brokenStatus.missing));
  check("状态：message 里点名缺失接口", /降级模式/.test(brokenStatus.message), brokenStatus.message);

  // 注册：有 tools 时成功、无 tools 时只告警
  const registered = [];
  const toolCtx = {
    get: (name) =>
      name === "tools"
        ? {
            register: (descriptor, handler) => {
              registered.push({ descriptor, handler });
            },
          }
        : undefined,
  };
  const warnings = [];
  const fakeDefineTool = (config) => config;
  const ok = await mod.registerStatusTool(toolCtx, (m) => warnings.push(m), { defineTool: fakeDefineTool });
  check("状态工具：tools 可用时注册成功", ok === true, JSON.stringify(warnings));
  check("状态工具：名字为 workspace_identity_status", registered[0]?.descriptor?.name === "workspace_identity_status", registered[0]?.descriptor?.name);
  const output = await registered[0].handler();
  check("状态工具：处理器返回 healthy 字段", typeof output?.healthy === "boolean", JSON.stringify(output).slice(0, 120));

  const noToolsWarn = [];
  const failed = await mod.registerStatusTool({ get: () => undefined }, (m) => noToolsWarn.push(m), { defineTool: fakeDefineTool });
  check("状态工具：无 tools 时返回 false 并告警", failed === false && noToolsWarn.length > 0, JSON.stringify(noToolsWarn));
}

const passed = results.filter((r) => r.ok).length;
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.label}${r.detail ? `  (${r.detail})` : ""}`);
console.log(`\n${passed}/${results.length} 通过`);
process.exit(passed === results.length ? 0 : 1);
