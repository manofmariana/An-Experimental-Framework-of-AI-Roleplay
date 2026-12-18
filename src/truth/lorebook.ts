import fs from "node:fs";
import { z } from "zod";
import {
  assertLorebookId,
  compareLoreEntries,
  isValidLorebookId,
  LoreEntrySchema,
  LOREBOOK_ID_PATTERN,
  sortLoreEntries,
  type LoreEntry,
} from "../types.js";

export { assertLorebookId, compareLoreEntries, isValidLorebookId, LOREBOOK_ID_PATTERN, sortLoreEntries };

const LorebookFileSchema = z.array(LoreEntrySchema);

/**
 * Lorebook（静态条目库容器）：ID 唯一性校验 + 确定性排序。
 * 排序规则：按 (order?.value ?? 0) 升序，同 order 按 id.value 字典序升序。
 * TAG 过滤已移交引擎，本类不做事前求值。
 */
export class Lorebook {
  private byId: Map<string, LoreEntry>;

  constructor(entries: LoreEntry[]) {
    this.byId = new Map();
    for (const entry of entries) {
      if (this.byId.has(entry.id.value)) {
        throw new Error(`lorebook 条目 ID 重复: ${entry.id.value}`);
      }
      this.byId.set(entry.id.value, entry);
    }
  }

  static load(filePath: string): Lorebook {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    return new Lorebook(LorebookFileSchema.parse(raw));
  }

  /**
   * 按 ID 取条目。铁律：去重校验存在性后返回确定性序（order 升序 + id 字典序），
   * 保证注入正文的内容是缓存稳定的确定性序列。
   */
  getByIds(ids: string[]): LoreEntry[] {
    const uniqueIds = [...new Set(ids)];
    const out: LoreEntry[] = [];
    for (const id of uniqueIds) {
      const entry = this.byId.get(id);
      if (!entry) throw new Error(`lorebook 条目不存在: ${id}`);
      out.push(entry);
    }
    return sortLoreEntries(out);
  }

  /** 全部条目（按 order 升序、同 order 按 id 字典序升序）。 */
  all(): LoreEntry[] {
    return sortLoreEntries([...this.byId.values()]);
  }
}
