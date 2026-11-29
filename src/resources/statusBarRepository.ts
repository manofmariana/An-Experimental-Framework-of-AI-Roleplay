/**
 * 状态栏模板文本仓储。
 *
 * statusbar.json 同时用于两处：run 根的档内副本（save/{runId}/statusbar.json，旁路
 * 产物，不进 Generation）与世界包基线（data/assets/{setId}/statusbar.json）。本层只做
 * 路径计算与文件 IO，不做 schema/语义校验（归 compile/statusBarTemplate 与路由层）。
 * 缺文件返回 null；写入走同目录 .tmp → rename 原子替换（Windows rename 有替换语义）。
 */
import fs from "node:fs";
import path from "node:path";

/** 状态栏模板文件名（run 根与世界包基线同名）。 */
export const STATUS_BAR_FILE = "statusbar.json";

/** 状态栏模板文件路径（dir = run 根或世界包根）。 */
export function statusBarPath(dir: string): string {
  return path.join(dir, STATUS_BAR_FILE);
}

/** 读状态栏模板全文：缺文件 → null；其余读取错误原样抛出。 */
export function readStatusBarFile(dir: string): string | null {
  try {
    return fs.readFileSync(statusBarPath(dir), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/** 原子写状态栏模板：同目录 .tmp 写入后 rename 覆盖目标（调用方已完成校验）。 */
export function writeStatusBarFile(dir: string, content: string): void {
  const target = statusBarPath(dir);
  const tmp = `${target}.tmp`;
  fs.writeFileSync(tmp, content, "utf8");
  fs.renameSync(tmp, target);
}
