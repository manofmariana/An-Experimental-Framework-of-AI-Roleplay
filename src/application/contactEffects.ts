/**
 * contact 标记解析与校验（纯逻辑）。
 *
 * 邀请者必须持有同名工具；targets 归一化（去 @ / 去重 / 去自己）后不得为空；
 * 每个目标必须出现在邀请者该工具的 list 中，且目标至少有一个工具与邀请者工具
 * 的 methods 交集非空（多工具取交集最大者，平手按工具名升序）；
 * 频道 methods = 邀请者工具与全部目标选中工具的全局交集（A/V 固定顺序去重）。
 * 任一条件不满足即抛错，调用方据此拒绝整步且不生成通知。
 */
import type { CharacterTool } from "../truth/charactersStore.js";
import { normalizeCid } from "../truth/identity.js";
import type { TruthStores } from "../truth/stores.js";
import type { ContactMarker } from "../types.js";
import { TOOL_METHODS, type ToolMethod } from "../vars/systemChar.js";

/** 解析结果：频道成员集与频道可用方法（A/V 固定顺序、已去重、非空）。 */
export interface ResolvedContact {
  tool: string;
  /** 归一化、去重、去自己后的目标（非空） */
  targets: string[];
  methods: ToolMethod[];
}

/** methods 交集（按 A/V 固定顺序去重；空数组 = 无交集）。 */
function intersectMethods(left: readonly string[], right: readonly string[]): ToolMethod[] {
  return TOOL_METHODS.filter((method) => left.includes(method) && right.includes(method));
}

/** 邀请者工具（同名；未配置 = undefined）。 */
function inviterToolOf(tools: readonly CharacterTool[], name: string): CharacterTool | undefined {
  return tools.find((tool) => tool.name === name);
}

function fail(message: string): never {
  throw new Error(`联系标记：${message}——拒绝该步`);
}

/**
 * 解析 contact 标记（邀请者视角；只读 tools，不读写频道/组等调度字段）。
 * 纯逻辑可重放：同一角色树与标记恒得同一结果。
 */
export function resolveContact(truth: TruthStores, inviter: string, marker: ContactMarker): ResolvedContact {
  const inviterTools = truth.characters.get(inviter).tools;
  const tool = inviterToolOf(inviterTools, marker.tool);
  if (tool === undefined) {
    fail(`邀请者 @${inviter} 没有名为「${marker.tool}」的工具`);
  }
  const list = new Set(tool.list.map(normalizeCid));
  const targets: string[] = [];
  for (const raw of marker.targets) {
    const target = normalizeCid(raw);
    if (target === inviter || targets.includes(target)) continue;
    targets.push(target);
  }
  if (targets.length === 0) {
    fail("目标列表归一化后为空（去 @ / 去重 / 去自己）");
  }
  const selectedMethods: ToolMethod[][] = [];
  for (const target of targets) {
    const state = truth.characters.all()[target];
    if (state === undefined) {
      fail(`目标 @${target} 不存在`);
    }
    if (state.alive === false) {
      throw new Error(`联系目标 @${target} 已死亡，无法建立远程通话`);
    }
    if (!list.has(target)) {
      fail(`目标 @${target} 不在工具「${marker.tool}」的 list 中`);
    }
    // 目标多工具：交集最大者；平手按工具名升序（UTF-16 字典序，确定性）
    let selected: { name: string; methods: ToolMethod[] } | null = null;
    for (const candidate of state.tools) {
      const common = intersectMethods(tool.methods, candidate.methods);
      if (common.length === 0) continue;
      if (
        selected === null ||
        common.length > selected.methods.length ||
        (common.length === selected.methods.length && candidate.name < selected.name)
      ) {
        selected = { name: candidate.name, methods: common };
      }
    }
    if (selected === null) {
      fail(`目标 @${target} 没有与工具「${marker.tool}」方法交集非空的工具`);
    }
    selectedMethods.push(selected.methods);
  }
  const channelMethods = TOOL_METHODS.filter(
    (method) => tool.methods.includes(method) && selectedMethods.every((methods) => methods.includes(method)),
  );
  if (channelMethods.length === 0) {
    fail(`工具「${marker.tool}」与全部目标选中工具没有共同方法（频道方法交集为空）`);
  }
  return { tool: marker.tool, targets, methods: channelMethods };
}
