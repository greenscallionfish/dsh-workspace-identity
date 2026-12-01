/**
 * Crash regression: a service read that Cordis refuses must never escape apply().
 *
 * The 0.7.0 release read `ctx.sessionPersistence` without declaring it in `inject`;
 * Cordis threw synchronously inside a ctx.effect callback and the whole host failed to
 * load ("dsh: fatal load failure"). This test reproduces that hostile context.
 *
 *   node test/crash.mjs
 */

const results = [];
const check = (label, ok, detail = "") => results.push({ label, ok, detail: ok ? "" : String(detail) });

// A Cordis-like context: reading an uninjected service property throws.
const services = new Set(["workingDirectory", "agents", "workspaceRegistry"]);
const raw = {
  logger: { info: () => {}, warn: () => {}, error: () => {} },
  get(name) {
    if (name === "sessionPersistence") return undefined; // optional service, absent
    return undefined;
  },
  effect(fn) {
    // Cordis runs the effect body immediately.
    fn();
    return () => {};
  },
  on() {
    return () => {};
  },
  tools: { register: () => () => {} },
  webServer: { register: () => () => {} },
  inject(_deps, cb) {
    cb(hostile);
  },
  workingDirectory: { get: () => null, set: () => {} },
  agents: { list: () => [] },
  workspaceRegistry: { list: () => [], get: () => undefined },
};

const hostile = new Proxy(raw, {
  get(target, prop) {
    if (typeof prop === "string" && !(prop in target) && !prop.startsWith("_")) {
      throw new Error(`cannot get property "${prop}" without inject`);
    }
    if (typeof prop === "string" && prop === "sessionPersistence") {
      throw new Error(`cannot get property "sessionPersistence" without inject`);
    }
    return target[prop];
  },
});

const mod = await import("../index.js");

// 1. apply() must not throw on this context.
let applyError = null;
try {
  mod.apply(hostile, {});
} catch (error) {
  applyError = error;
}
check("apply 在敌对上下文下不抛错", applyError === null, applyError?.message);

// 2. The header reconciler must degrade, not throw.
let reconcileError = null;
let reconcileResult = null;
try {
  reconcileResult = await mod.reconcileSessionHeaders(hostile);
} catch (error) {
  reconcileError = error;
}
check("reconcileSessionHeaders 不抛错", reconcileError === null, reconcileError?.message);
check("缺少服务时返回空结果", Array.isArray(reconcileResult?.repaired) && reconcileResult.repaired.length === 0);
check("说明了不可用原因", String(reconcileResult?.skipped?.[0]?.reason ?? "").includes("不可用"), JSON.stringify(reconcileResult?.skipped));

// 3. Core helpers stay usable with minimal context.
check("sweep 在无会话时返回空数组", (await mod.sweep(hostile)).length === 0);
check("auditLinks 在无注册表时安全", Array.isArray(mod.auditLinks(hostile)));

const passed = results.filter((r) => r.ok).length;
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.label}${r.detail ? `  (${r.detail})` : ""}`);
console.log(`\n${passed}/${results.length} 通过`);
// apply() starts a poll interval; exit explicitly instead of waiting for an empty loop.
process.exit(passed === results.length ? 0 : 1);
