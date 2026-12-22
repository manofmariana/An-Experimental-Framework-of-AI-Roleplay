/**
 * 前端样式令牌契约（contract 层：读盘校验 web/ 静态文件）。
 *
 * 钉死三件事：设计令牌只在 tokens.css 定义、其余样式只引用 var(--of-*)；
 * index.html 按 tokens → components → style 顺序装三层样式；
 * 明暗双主题色板块完整且对称；应用壳布局与冻结的状态栏/通用组件类名都有落点。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "web");

const COLOR_HEX = /#[0-9a-fA-F]{3,8}\b/g;
const COLOR_FUNCTIONAL = /\b(?:rgb|rgba|hsl|hsla)\s*\(/g;

/** 23 个冻结状态栏类名（模板部件与宿主共用；改名视为破坏契约）。 */
const STATUS_CLASSES = [
  "status-zone",
  "status-zone-side",
  "status-zone-bottom",
  "status-toolbar",
  "status-parts",
  "status-tree",
  "status-empty",
  "status-hint",
  "status-part",
  "status-part-menu",
  "status-card",
  "status-progress",
  "status-progress-bar",
  "status-progress-fill",
  "status-text",
  "status-menu",
  "status-menu-head",
  "status-menu-kids",
  "status-key",
  "status-value",
  "status-denied",
  "status-revealed",
  "status-missing",
];

/** 通用组件类（components.css 提供，页面与壳共同消费）。 */
const COMPONENT_CLASSES = [
  "of-btn",
  "of-modal-overlay",
  "of-tabs",
  "of-tree",
  "of-table",
  "of-empty",
  "of-error",
  "of-loading",
];

/** tokens.css 必须提供的核心令牌（背景/边框/文字/语义/角色/间距/圆角/字体/阴影/层级/布局与状态栏参数）。 */
const REQUIRED_TOKENS = [
  "--of-bg-canvas",
  "--of-bg-surface",
  "--of-bg-elevated",
  "--of-bg-overlay",
  "--of-bg-interactive",
  "--of-bg-code",
  "--of-bg-scrim",
  "--of-border-subtle",
  "--of-border-default",
  "--of-border-muted",
  "--of-border-strong",
  "--of-border-focus",
  "--of-text-strong",
  "--of-text-primary",
  "--of-text-body",
  "--of-text-secondary",
  "--of-text-muted",
  "--of-text-code",
  "--of-accent",
  "--of-success",
  "--of-warning",
  "--of-danger",
  "--of-role-player",
  "--of-role-character",
  "--of-role-gm",
  "--of-role-prose",
  "--of-role-incident",
  "--of-role-skill",
  "--of-space-1",
  "--of-space-2",
  "--of-space-3",
  "--of-space-4",
  "--of-space-5",
  "--of-space-6",
  "--of-radius-sm",
  "--of-radius-md",
  "--of-radius-lg",
  "--of-radius-xl",
  "--of-radius-2xl",
  "--of-radius-pill",
  "--of-font-sans",
  "--of-font-mono",
  "--of-shadow-sm",
  "--of-shadow-md",
  "--of-shadow-lg",
  "--of-z-drawer",
  "--of-z-modal",
  "--of-z-toast",
  "--of-ease",
  "--of-duration-fast",
  "--of-duration-base",
  "--of-nav-width",
  "--of-nav-width-collapsed",
  "--of-topbar-height",
  "--of-side-width",
  "--of-side-width-md",
  "--of-stage-max-width",
  "--of-status-blur",
  "--of-status-bottom-max-h",
  "--of-status-bar-width",
  "--of-status-bar-height",
];

/** 明暗两套主题都必须重申的色板令牌（背景/边框/文字/语义/角色/主按钮/阴影）。 */
const THEME_CORE_TOKENS = [
  "--of-bg-canvas",
  "--of-bg-surface",
  "--of-bg-elevated",
  "--of-bg-overlay",
  "--of-bg-interactive",
  "--of-bg-code",
  "--of-bg-scrim",
  "--of-border-default",
  "--of-border-input",
  "--of-border-focus",
  "--of-text-strong",
  "--of-text-primary",
  "--of-text-body",
  "--of-text-secondary",
  "--of-accent",
  "--of-success",
  "--of-warning",
  "--of-danger",
  "--of-role-player",
  "--of-role-player-bg",
  "--of-role-character",
  "--of-role-character-bg",
  "--of-role-gm",
  "--of-role-gm-bg",
  "--of-role-prose",
  "--of-role-prose-bg",
  "--of-role-incident",
  "--of-role-incident-bg",
  "--of-role-skill",
  "--of-role-skill-bg",
  "--of-btn-primary-bg",
  "--of-btn-primary-hover",
  "--of-btn-primary-text",
  "--of-shadow-sm",
  "--of-shadow-md",
  "--of-shadow-lg",
];

const THEMES = ["light", "dark"] as const;

/** 资源条语义令牌：亮/暗两套主题都必须成对提供（HP/低血/MP/SP/默认/轨道）。 */
const RESOURCE_TOKENS = [
  "--of-res-track",
  "--of-res-hp",
  "--of-res-hp-low",
  "--of-res-mp",
  "--of-res-sp",
  "--of-res-default",
];

function readWebFile(name: string): string {
  return fs.readFileSync(path.join(WEB_DIR, name), "utf8");
}

/** 递归列出 web/ 下的 .css 相对路径（"a/b.css"，正斜杠）。 */
function listCssFiles(dir = WEB_DIR, prefix = ""): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...listCssFiles(path.join(dir, entry.name), relative));
    else if (entry.name.endsWith(".css")) files.push(relative);
  }
  return files.sort();
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, " ");
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 某类名作为独立 token 出现在样式表中（避免 .status-zone 误命中 .status-zone-bottom）。 */
function hasClass(css: string, className: string): boolean {
  return new RegExp(`\\.${escapeRegExp(className)}(?![\\w-])`).test(css);
}

function colorLiterals(text: string): string[] {
  return [...text.matchAll(COLOR_HEX), ...text.matchAll(COLOR_FUNCTIONAL)].map((match) => match[0]);
}

/** 取首个匹配选择器的声明块正文（块内无嵌套，闭合大括号独占行首）。 */
function cssBlock(css: string, selector: string): string {
  const start = css.indexOf(selector);
  assert.ok(start >= 0, `缺少 ${selector} 块`);
  const open = css.indexOf("{", start);
  const close = css.indexOf("\n}", open);
  assert.ok(open >= 0 && close > open, `${selector} 块未闭合`);
  return css.slice(open + 1, close);
}

/** 块内声明的令牌名（排序后便于对称比较）。 */
function blockTokenNames(block: string): string[] {
  return [...block.matchAll(/(--of-[a-z0-9-]+)\s*:/g)].map((match) => match[1] ?? "").sort();
}

/** 某主题显式色板块的正文。 */
function themeBlock(css: string, theme: (typeof THEMES)[number]): string {
  return cssBlock(stripComments(css), `[data-theme="${theme}"] {`);
}

describe("设计令牌单一出处", () => {
  it("web/tokens.css 存在且包含核心 --of-* 令牌集合", () => {
    const files = listCssFiles();
    assert.ok(files.includes("tokens.css"), `web/ 下未找到 tokens.css：${files.join(", ")}`);

    const tokens = readWebFile("tokens.css");
    assert.match(tokens, /:root\s*\{/, "tokens.css 必须有 :root 定义块");
    for (const token of REQUIRED_TOKENS) {
      assert.match(tokens, new RegExp(`${escapeRegExp(token)}\\s*:`), `缺少令牌 ${token}`);
    }
  });

  it("除 tokens.css 外，所有 CSS 剥离注释后零裸色值", () => {
    const others = listCssFiles().filter((file) => file !== "tokens.css");
    assert.ok(others.includes("style.css"), "style.css 必须参与扫描");
    assert.ok(others.includes("components.css"), "components.css 必须参与扫描");

    for (const file of others) {
      const stripped = stripComments(readWebFile(file));
      const found = colorLiterals(stripped);
      assert.deepEqual(found, [], `${file} 残留裸色值：${found.join(", ")}`);
    }
  });

  it("除 tokens.css 外，注释里也不写裸色值（防静态扫描误报）", () => {
    for (const file of listCssFiles().filter((name) => name !== "tokens.css")) {
      const raw = readWebFile(file);
      assert.deepEqual(colorLiterals(raw), [], `${file} 注释含裸色值`);
    }
  });

  it("样式只引用 tokens.css 已定义的令牌", () => {
    const defined = new Set(
      [...readWebFile("tokens.css").matchAll(/(--of-[a-z0-9-]+)\s*:/g)].map((match) => match[1]),
    );
    assert.ok(defined.size > 0);

    for (const file of listCssFiles()) {
      const css = readWebFile(file);
      for (const match of css.matchAll(/var\((--of-[a-z0-9-]+)\)/g)) {
        const token = match[1];
        assert.ok(token !== undefined && defined.has(token), `${file} 引用了未定义令牌 ${token}`);
      }
    }
  });
});

describe("明暗双主题色板", () => {
  it("tokens.css 同时提供 [data-theme=\"light\"] 与 [data-theme=\"dark\"] 两个色板块", () => {
    const css = readWebFile("tokens.css");
    for (const theme of THEMES) {
      assert.ok(themeBlock(css, theme).trim().length > 0, `缺少 [data-theme="${theme}"] 块`);
    }
  });

  it("两个主题块都定义核心背景/边框/文字/语义/角色/主按钮/阴影令牌", () => {
    const css = readWebFile("tokens.css");
    for (const theme of THEMES) {
      const block = themeBlock(css, theme);
      for (const token of THEME_CORE_TOKENS) {
        assert.match(
          block,
          new RegExp(`${escapeRegExp(token)}\\s*:`),
          `[data-theme="${theme}"] 缺少令牌 ${token}`,
        );
      }
    }
  });

  it("两个主题块的令牌集合一致（切换不残留上一主题的值）", () => {
    const css = readWebFile("tokens.css");
    const light = blockTokenNames(themeBlock(css, "light"));
    const dark = blockTokenNames(themeBlock(css, "dark"));
    assert.ok(light.length >= THEME_CORE_TOKENS.length, "亮色块令牌数量不足");
    assert.deepEqual(dark, light);
  });

  it("结构、圆角、动效与布局令牌留在 :root（与主题无关）", () => {
    const rootBlock = cssBlock(stripComments(readWebFile("tokens.css")), ":root {");
    for (const token of [
      "--of-radius-xl",
      "--of-radius-2xl",
      "--of-ease",
      "--of-duration-fast",
      "--of-duration-base",
      "--of-stage-max-width",
      "--of-nav-width",
    ]) {
      assert.match(rootBlock, new RegExp(`${escapeRegExp(token)}\\s*:`), `:root 缺少令牌 ${token}`);
    }
  });

  it("系统深色偏好只兜底未显式选择亮色的根元素", () => {
    const css = stripComments(readWebFile("tokens.css"));
    assert.match(css, /@media \(prefers-color-scheme: dark\)/, "缺少系统深色偏好兜底块");
    assert.match(
      css,
      /:root:not\(\[data-theme="light"\]\)\s*\{[^}]*--of-bg-surface\s*:/,
      "兜底块必须只作用于未显式选择亮色的根元素，并重定义背景色",
    );
  });

  it("6 个资源条令牌在 :root、系统暗色兜底与亮/暗主题块中成对存在", () => {
    const css = readWebFile("tokens.css");
    const stripped = stripComments(css);

    const rootBlock = cssBlock(stripped, ":root {");
    const mediaBlock = stripped.slice(stripped.indexOf("@media (prefers-color-scheme: dark)"));
    for (const token of RESOURCE_TOKENS) {
      assert.match(rootBlock, new RegExp(`${escapeRegExp(token)}\\s*:`), `:root 缺少 ${token}`);
      assert.match(mediaBlock, new RegExp(`${escapeRegExp(token)}\\s*:`), `系统暗色兜底缺少 ${token}`);
    }

    for (const theme of THEMES) {
      const block = themeBlock(css, theme);
      for (const token of RESOURCE_TOKENS) {
        assert.match(
          block,
          new RegExp(`${escapeRegExp(token)}\\s*:`),
          `[data-theme="${theme}"] 缺少资源条令牌 ${token}`,
        );
      }
    }
  });
});

describe("index.html 装配契约", () => {
  it("三层样式按 tokens → components → style 顺序加载", () => {
    const html = readWebFile("index.html");
    const hrefs = [...html.matchAll(/<link[^>]*rel="stylesheet"[^>]*href="([^"]+)"/g)]
      .map((match) => match[1])
      .filter((href): href is string => href !== undefined);
    assert.deepEqual(hrefs, ["tokens.css", "components.css", "style.css"]);
  });

  it("body 只留应用挂载点与入口脚本（壳由 app.js 装配）", () => {
    const html = readWebFile("index.html");
    assert.match(html, /<div id="app"><\/div>/);
    assert.match(html, /<script type="module" src="app\.js"><\/script>/);
    assert.doesNotMatch(html, /id="side"/, "导航由 createAppShell 生成，不写在 HTML");
    assert.doesNotMatch(html, /id="content"/, "内容宿主由 createAppShell 生成，不写在 HTML");
    assert.equal([...html.matchAll(/<link /g)].length, 3);
  });
});

describe("样式类名契约", () => {
  it("23 个冻结状态栏类名均有样式定义", () => {
    const css = stripComments(`${readWebFile("components.css")}\n${readWebFile("style.css")}`);
    for (const className of STATUS_CLASSES) {
      assert.ok(hasClass(css, className), `缺少状态栏类 .${className}`);
    }
    assert.equal(STATUS_CLASSES.length, 23);
  });

  it("通用组件类在 components.css 中齐全", () => {
    const css = stripComments(readWebFile("components.css"));
    for (const className of COMPONENT_CLASSES) {
      assert.ok(hasClass(css, className), `缺少通用组件类 .${className}`);
    }
  });

  it("状态栏参数走令牌：底部区滚动、遮挡模糊、进度条尺寸", () => {
    const css = readWebFile("style.css");
    assert.match(
      css,
      /\.status-zone-bottom\s*\{[^}]*max-height:\s*var\(--of-status-bottom-max-h\)/,
      "底部状态区必须限高",
    );
    assert.match(
      css,
      /\.status-zone-bottom\s*\{[^}]*overflow-y:\s*auto/,
      "底部状态区必须可滚动",
    );
    assert.match(css, /\.status-denied\s*\{[^}]*filter:\s*blur\(var\(--of-status-blur\)\)/);
    assert.match(css, /\.status-progress-bar\s*\{[^}]*width:\s*var\(--of-status-bar-width\)/);
    assert.match(css, /\.status-progress-bar\s*\{[^}]*height:\s*var\(--of-status-bar-height\)/);
  });
});

describe("应用壳样式契约", () => {
  const css = readWebFile("style.css");

  it("全视口骨架与主列布局", () => {
    assert.match(css, /html,\s*body,\s*#app\s*\{[^}]*height:\s*100%[^}]*margin:\s*0/);
    assert.match(css, /\.app-shell\s*\{[^}]*display:\s*flex[^}]*overflow:\s*hidden/);
    assert.match(css, /#shell-main\.shell-main\s*\{[^}]*flex:\s*1[^}]*min-width:\s*0/);
  });

  it("导航宽度、折叠收窄与顶栏高度走令牌", () => {
    assert.match(css, /#side\.shell-nav\s*\{[^}]*width:\s*var\(--of-nav-width\)/);
    assert.match(
      css,
      /\.app-shell\.is-nav-collapsed #side\s*\{[^}]*width:\s*var\(--of-nav-width-collapsed\)/,
    );
    assert.match(css, /#topbar\.shell-topbar\s*\{[^}]*height:\s*var\(--of-topbar-height\)/);
    assert.match(
      css,
      /#content\.shell-content\s*\{[^}]*padding:\s*var\(--of-space-4\)\s+var\(--of-space-5\)/,
    );
    assert.match(css, /#content\.content-play\s*\{[^}]*overflow:\s*hidden/);
  });

  it("折叠态隐藏长文案、显示短标", () => {
    assert.match(css, /\.app-shell\.is-nav-collapsed \.shell-nav-label[^{]*\{[^}]*display:\s*none/);
    assert.match(css, /\.app-shell\.is-nav-collapsed \.shell-brand-full[^{]*\{[^}]*display:\s*none/);
    assert.match(
      css,
      /\.app-shell\.is-nav-collapsed \.shell-nav-short[^{]*\{[^}]*display:\s*(?:block|inline)/,
    );
  });

  it("1279px 断点收窄侧栏，899px 断点转抽屉", () => {
    const narrow = css.slice(css.indexOf("@media (max-width: 1279px)"));
    assert.match(narrow, /@media \(max-width: 1279px\)\s*\{\s*#sidepanel\s*\{\s*width:\s*var\(--of-side-width-md\)/);
    assert.match(css, /@media \(max-width: 899px\)/);

    const drawer = css.slice(css.indexOf("@media (max-width: 899px)"));
    assert.match(drawer, /#side\.shell-nav\s*\{[^}]*position:\s*fixed/);
    assert.match(drawer, /#side\.shell-nav\s*\{[^}]*z-index:\s*var\(--of-z-drawer\)/);
    assert.match(drawer, /#side\.shell-nav\s*\{[^}]*transform:\s*translateX\(-100%\)/);
    assert.match(drawer, /\.app-shell\.is-drawer-open #side\s*\{[^}]*transform:\s*translateX\(0\)/);
    assert.match(drawer, /\.shell-menu-btn\s*\{[^}]*display:\s*flex/);
    assert.match(drawer, /\.app-shell\.is-drawer-open \.shell-backdrop\s*\{[^}]*display:\s*block/);
  });
});

describe("前端通用组件导入契约（防纯 JS 漏导）", () => {
  function listJsFiles(dir = WEB_DIR, prefix = ""): string[] {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...listJsFiles(full, rel));
      else if (entry.isFile() && entry.name.endsWith(".js")) out.push(rel);
    }
    return out.sort();
  }

  function stripJsComments(source: string): string {
    return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  }

  it("web/ 下调用 web/ui/ 通用工厂的 JS 文件均已显式导入或局部声明", () => {
    const uiFiles = listJsFiles().filter((file) => file.startsWith("ui/") && file !== "ui/index.js");
    const uiFactories = new Set<string>();
    for (const file of uiFiles) {
      const code = stripJsComments(readWebFile(file));
      for (const match of code.matchAll(/export\s+function\s+(create[A-Z]\w*)\b/g)) {
        if (match[1]) uiFactories.add(match[1]);
      }
    }
    assert.ok(uiFactories.has("createModal"), "应识别出 web/ui 导出的 createModal");

    const consumers = listJsFiles().filter((file) => !file.startsWith("ui/"));
    for (const file of consumers) {
      const code = stripJsComments(readWebFile(file));
      const imported = new Set<string>();
      for (const match of code.matchAll(/import\s*\{([^}]+)\}\s*from\s*["'][^"']+["']/g)) {
        const block = match[1] ?? "";
        for (const part of block.split(",")) {
          const trimmed = part.trim();
          if (!trimmed) continue;
          const alias = trimmed.split(/\s+as\s+/).pop()?.trim();
          if (alias) imported.add(alias);
        }
      }
      for (const match of code.matchAll(/(?:function|const|let|var)\s+(create[A-Z]\w*)\b/g)) {
        if (match[1]) imported.add(match[1]);
      }
      for (const name of uiFactories) {
        const callPattern = new RegExp(`(?<!\\.)\\b${escapeRegExp(name)}\\s*\\(`);
        if (callPattern.test(code)) {
          assert.ok(imported.has(name), `${file} 调用了 ${name}() 但未导入或声明`);
        }
      }
    }
  });
});

describe("作者工作台布局防错位契约", () => {
  it("空加载态不占位、世界书右栏防挤压重叠", () => {
    const css = readWebFile("style.css");
    assert.match(css, /\.world-loadstate:empty\s*\{\s*display:\s*none;/);
    assert.match(css, /\.world-lore-detail\s*>\s*\*\s*\{\s*flex:\s*none;/);
  });

  it("纵向滚动卡片防压扁（flex-shrink: 0）且工作区铺展无窄 max-width 截断", () => {
    const css = readWebFile("style.css");
    const comp = readWebFile("components.css");
    assert.match(css, /\.author-section-card\s*\{[^}]*flex-shrink:\s*0\s*;/);
    assert.match(css, /\.world-core-card\s*\{[^}]*flex-shrink:\s*0\s*;/);
    assert.match(css, /\.routes-card\s*\{[^}]*flex-shrink:\s*0\s*;/);
    assert.match(comp, /\.of-card\s*\{[^}]*flex-shrink:\s*0\s*;/);

    const ruleOf = (src: string, selector: string): string => {
      const m = src.match(new RegExp(`${escapeRegExp(selector)}\\s*\\{([^}]*)\\}`));
      assert.ok(m, `应存在规则 ${selector}`);
      return m[1]!;
    };
    assert.doesNotMatch(ruleOf(css, ".world-core-editor"), /max-width\s*:/);
    assert.doesNotMatch(ruleOf(css, ".openings-editor"), /max-width\s*:/);
    assert.doesNotMatch(ruleOf(css, ".openings-head-text"), /max-width\s*:/);
    assert.doesNotMatch(ruleOf(css, ".char-detail-body"), /max-width\s*:/);
    assert.match(css, /\.routes-field-hint\s*\{[^}]*word-break:\s*break-word\s*;/);
  });
});
