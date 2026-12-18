/**
 * 档内 lore 副本（Generation 内 lores.json = {books, changelog}）。
 * 新会话创建时把世界包全部世界书拷入存档，档内增删改只动副本（防污染原始 data/）。
 * 条目 = {id, content, order?, enabled?} 全末端外壳（TAG 挂载全部落在 content 末端）。
 * changelog 逐条记录严格可逆变更（add/delete/update/create_book/delete_book + bookId + seq 锚）；
 * rollbackLore 按 changelog 从当前逐轮反向回滚到指定 seq。
 * 纯内存容器（无 IO）：落盘由 GenerationRepository 在步边界整代提交。
 */
import { z } from "zod";
import { assertLorebookId, LoreEntrySchema, sortLoreEntries, type LoreEntry } from "../types.js";
import { Lorebook } from "./lorebook.js";

const LoreEntryAddChangeSchema = z.object({
  seq: z.number(),
  bookId: z.string().min(1),
  op: z.literal("add"),
  before: LoreEntrySchema.nullable(),
  after: LoreEntrySchema.nullable(),
  before_index: z.number().int().nonnegative().optional(),
});

const LoreEntryDeleteChangeSchema = z.object({
  seq: z.number(),
  bookId: z.string().min(1),
  op: z.literal("delete"),
  before: LoreEntrySchema.nullable(),
  after: LoreEntrySchema.nullable(),
  before_index: z.number().int().nonnegative().optional(),
});

const LoreEntryUpdateChangeSchema = z.object({
  seq: z.number(),
  bookId: z.string().min(1),
  op: z.literal("update"),
  before: LoreEntrySchema.nullable(),
  after: LoreEntrySchema.nullable(),
  before_index: z.number().int().nonnegative().optional(),
});

const LoreCreateBookChangeSchema = z.object({
  seq: z.number(),
  bookId: z.string().min(1),
  op: z.literal("create_book"),
});

const LoreDeleteBookChangeSchema = z.object({
  seq: z.number(),
  bookId: z.string().min(1),
  op: z.literal("delete_book"),
  before_entries: z.array(LoreEntrySchema).optional(),
});

export const LoreChangeSchema = z.discriminatedUnion("op", [
  LoreEntryAddChangeSchema,
  LoreEntryDeleteChangeSchema,
  LoreEntryUpdateChangeSchema,
  LoreCreateBookChangeSchema,
  LoreDeleteBookChangeSchema,
]);
export type LoreChange = z.infer<typeof LoreChangeSchema>;

/** lores.json 文件 codec（schema_version 单点化后本文件不再盖章）。 */
export const LoresFileSchema = z.object({
  books: z.record(z.string().min(1), z.array(LoreEntrySchema)),
  changelog: z.array(LoreChangeSchema),
});
export type LoresFile = z.infer<typeof LoresFileSchema>;

type LoreEntryChange = Extract<LoreChange, { op: "add" | "delete" | "update" }>;

/** 对单本书应用一次条目级变更（纯函数），update 保留原位置、add 追加。 */
function applyEntries(entries: LoreEntry[], change: LoreEntryChange): LoreEntry[] {
  const id = (change.after ?? change.before)!.id.value;
  const index = entries.findIndex((entry) => entry.id.value === id);
  if (change.after === null) return entries.filter((entry) => entry.id.value !== id);
  if (index < 0) return [...entries, change.after];
  const next = [...entries];
  next[index] = change.after;
  return next;
}

/** 反向撤销单本书的一次条目级变更（纯函数）：优先按 before_index 恢复原位置。 */
function revertEntries(entries: LoreEntry[], change: LoreEntryChange): LoreEntry[] {
  const id = (change.before ?? change.after)!.id.value;
  const rest = entries.filter((entry) => entry.id.value !== id);
  if (change.before === null) return rest;
  const index = change.before_index ?? rest.length;
  const next = [...rest];
  next.splice(Math.min(index, next.length), 0, change.before);
  return next;
}

/** 对多书本字典应用一次变更（纯函数）。 */
function applyBookChange(books: Record<string, LoreEntry[]>, change: LoreChange): Record<string, LoreEntry[]> {
  if (change.op === "create_book") {
    if (Object.hasOwn(books, change.bookId)) {
      throw new Error(`世界书已存在: ${change.bookId}`);
    }
    return { ...books, [change.bookId]: [] };
  }
  if (change.op === "delete_book") {
    if (!Object.hasOwn(books, change.bookId)) {
      throw new Error(`世界书不存在: ${change.bookId}`);
    }
    const next = { ...books };
    delete next[change.bookId];
    return next;
  }
  const current = books[change.bookId] ?? [];
  return { ...books, [change.bookId]: applyEntries(current, change) };
}

/** 反向撤销一次变更（纯函数）。 */
function revertBookChange(books: Record<string, LoreEntry[]>, change: LoreChange): Record<string, LoreEntry[]> {
  if (change.op === "create_book") {
    const next = { ...books };
    delete next[change.bookId];
    return next;
  }
  if (change.op === "delete_book") {
    return { ...books, [change.bookId]: [...(change.before_entries ?? [])] };
  }
  const current = books[change.bookId] ?? [];
  return { ...books, [change.bookId]: revertEntries(current, change) };
}

/**
 * 回溯（纯函数）：按 changelog 从当前逐轮反向回滚到 targetSeq
 * （撤销所有 seq > target 的变更，changelog 同步截断）。
 */
export function rollbackLore(file: LoresFile, targetSeq: number): LoresFile {
  const books: Record<string, LoreEntry[]> = {};
  for (const [bookId, entries] of Object.entries(file.books)) {
    books[bookId] = [...entries];
  }
  const remaining: LoreChange[] = [];
  const toRevert: LoreChange[] = [];
  for (const c of file.changelog) {
    if (c.seq > targetSeq) toRevert.push(c);
    else remaining.push(c);
  }
  let nextBooks = books;
  for (const c of [...toRevert].reverse()) {
    nextBooks = revertBookChange(nextBooks, c);
  }
  return { books: nextBooks, changelog: remaining };
}

export class LoreStore {
  private data: LoresFile;

  constructor(data: LoresFile) {
    this.data = JSON.parse(JSON.stringify(data)) as LoresFile;
  }

  /** 新会话：把世界包全部世界书拷入存档（此后只动副本）。 */
  static initFrom(books: Record<string, LoreEntry[]>): LoreStore {
    const normalized: Record<string, LoreEntry[]> = {};
    for (const bookId of Object.keys(books).sort((a, b) => a.localeCompare(b))) {
      assertLorebookId(bookId);
      const entries = new Lorebook(books[bookId] ?? []).all();
      normalized[bookId] = entries;
    }
    return new LoreStore({ books: normalized, changelog: [] });
  }

  /** 整代提交的写盘数据源（lores.json 信封）。 */
  saveData(): LoresFile {
    return this.data;
  }

  /** 数据整体替换（错误再同步用：对象身份保持，内容回到指定 Generation）。 */
  restoreData(data: LoresFile): void {
    this.data = JSON.parse(JSON.stringify(data)) as LoresFile;
  }

  /** 全部书本 ID（按字典序升序）。 */
  bookIds(): string[] {
    return Object.keys(this.data.books).sort((a, b) => a.localeCompare(b));
  }

  /** 单本世界书（内存视图，查询沿用 Lorebook 的确定性规则；不存在返回 undefined）。 */
  book(bookId: string): Lorebook | undefined {
    const entries = this.data.books[bookId];
    return entries === undefined ? undefined : new Lorebook(entries);
  }

  /** 全部世界书只读字典（键按 bookId 字典序，每本书内按 order 升序 + id 字典序）。 */
  books(): Record<string, LoreEntry[]> {
    const out: Record<string, LoreEntry[]> = {};
    for (const bookId of this.bookIds()) {
      out[bookId] = sortLoreEntries(this.data.books[bookId] ?? []);
    }
    return out;
  }

  /** 档内增删改（严格可逆：记录 before/after/before_entries、原位置与 seq 锚）。 */
  applyChange(change: LoreChange): void {
    const parsed = LoreChangeSchema.parse(change);
    assertLorebookId(parsed.bookId);
    let recorded: LoreChange = parsed;
    if (parsed.op === "delete_book") {
      if (!Object.hasOwn(this.data.books, parsed.bookId)) {
        throw new Error(`世界书不存在: ${parsed.bookId}`);
      }
      recorded = {
        ...parsed,
        before_entries: [...(this.data.books[parsed.bookId] ?? [])],
      };
    } else if (parsed.op !== "create_book") {
      const current = this.data.books[parsed.bookId] ?? [];
      const beforeIndex = parsed.before === null
        ? undefined
        : current.findIndex((entry) => entry.id.value === parsed.before!.id.value);
      recorded = beforeIndex === undefined || beforeIndex < 0
        ? parsed
        : { ...parsed, before_index: beforeIndex };
    }
    this.data = {
      books: applyBookChange(this.data.books, recorded),
      changelog: [...this.data.changelog, recorded],
    };
  }

  /** 回溯到指定 seq。 */
  rollbackToSeq(targetSeq: number): void {
    this.data = rollbackLore(this.data, targetSeq);
  }
}
