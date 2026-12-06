import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { loadPackPlaceholders, loadPackPrompts } from "../src/application/sessionFactory.js";
import { validatePlaceholders } from "../src/compile/placeholders.js";
import {
  extractPlaceholders,
  loadTemplate,
  validateTemplate,
} from "../src/compile/template.js";
import { resolveWorldDir } from "../src/config.js";
import { packPromptsDir } from "../src/resources/worldRepository.js";
import { PROMPT_TEMPLATE_IDS } from "../src/truth/promptsStore.js";
import { parseSys } from "../src/truth/sysStore.js";

/** 出厂世界包目录与其内 prompts/。 */
const FACTORY_WORLD_DIR = resolveWorldDir();
const FACTORY_PROMPTS_DIR = packPromptsDir(FACTORY_WORLD_DIR);

describe("extractPlaceholders", () => {
  it("按出现顺序去重提取", () => {
    assert.deepEqual(
      extractPlaceholders("{{a}} x {{b}} y {{a}} {{c_d}}"),
      ["a", "b", "c_d"],
    );
    assert.deepEqual(extractPlaceholders("无占位符 {\"json\": 1}"), []);
  });
});

describe("validateTemplate（结构 + 占位符合法性）", () => {
  it("合法模板通过", () => {
    const t = validateTemplate(
      {
        id: "x",
        modules: [{ key: "m", role: "system", content: "你好 {{name}}" }],
      },
      ["name"],
    );
    assert.equal(t.id, "x");
  });

  it("未知占位符报错并列出模块 key 与占位符名", () => {
    assert.throws(
      () =>
        validateTemplate(
          {
            id: "x",
            modules: [
              { key: "head", role: "system", content: "{{known}}" },
              { key: "tail", role: "user", content: "{{ghost_a}} 与 {{ghost_b}}" },
            ],
          },
          ["known"],
        ),
      (err: Error) =>
        err.message.includes("tail") &&
        err.message.includes("ghost_a") &&
        err.message.includes("ghost_b") &&
        !err.message.includes("known"),
    );
  });

  it("非法结构抛错（缺字段/非法 role）", () => {
    assert.throws(() => validateTemplate({ id: "x" }, []));
    assert.throws(() =>
      validateTemplate({ id: "x", modules: [{ key: "m", role: "god", content: "" }] }, []),
    );
  });
});

describe("出厂模板 × 占位符目录（data/assets/{包}/prompts/）", () => {
  const catalog = loadPackPlaceholders(FACTORY_WORLD_DIR);

  for (const id of PROMPT_TEMPLATE_IDS) {
    it(`${id}：模板可加载，占位符全部在目录内`, () => {
      const t = loadTemplate(id, Object.keys(catalog), FACTORY_PROMPTS_DIR);
      assert.equal(t.id, id);
      assert.ok(t.modules.length >= 2);
      // 尾部模块是动态内容（编辑约定：动态置尾）
      const used = new Set(t.modules.flatMap((m) => extractPlaceholders(m.content)));
      for (const key of used) assert.ok(key in catalog, `{{${key}}} 应在占位符目录内`);
    });
  }

  it("loadPackPrompts 矩阵全量齐备；目录语义机检通过", () => {
    const templates = loadPackPrompts(FACTORY_WORLD_DIR, catalog);
    assert.deepEqual(templates.map((tpl) => tpl.id), [...PROMPT_TEMPLATE_IDS]);
    // 与装配同一口径的语义机检（四根路径到末端/置后同轴/分支记号）——机检上下文 =
    // 该包变量体系三文件（tags/vars-template/vars-tags，与包基线编辑校验同基准）
    const read = (name: string): unknown => JSON.parse(fs.readFileSync(path.join(FACTORY_WORLD_DIR, name), "utf8"));
    const sys = parseSys({
      tagRegistry: read("tags.json"),
      varsTemplate: read("vars-template.json"),
      varsTags: read("vars-tags.json"),
      effectsRegistry: read("effects.json"),
    });
    validatePlaceholders(catalog, { template: sys.template, registry: sys.tagRegistry });
  });

  it("character.decision 的 contact/confirm 示例带扩员 mode 与 publicCids 说明", () => {
    const text = loadTemplate("character.decision", Object.keys(catalog), FACTORY_PROMPTS_DIR)
      .modules.map((m) => m.content)
      .join("\n");

    // contact：邀请者侧 mode 示例 + publicCids（省略 = 合格成员全员）
    assert.ok(text.includes('"type":"contact","tool":"电话","targets":["<CID_甲>"],"mode":"private"'), "contact 示例带 mode");
    assert.ok(text.includes("`publicCids`"), "public 可用 publicCids 指定子集");
    assert.ok(text.includes("只管邀请者这一侧"), "contact 的 mode 只影响邀请者一侧");

    // confirm：应答者侧 mode 示例；双方各自独立
    assert.ok(text.includes('"type":"confirm","mode":"private"'), "confirm 示例带 mode");
    assert.ok(text.includes("双方的 mode 各自独立，只影响自己那一组"), "两侧 mode 互不影响");
    assert.ok(text.includes("（`publicCids` 可指定子集，省略 = 该组全部合格成员）"), "publicCids 缺省 = 全员");

    // 思维链补扩员判断
    assert.ok(text.includes("是否公开本方同组"));
    assert.ok(text.includes("自己这一侧的 private/public"));
  });
});
