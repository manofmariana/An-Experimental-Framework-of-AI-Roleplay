/**
 * 零依赖原生 <canvas> 角色头像剪裁器与全视图头像渲染助手。
 *
 * 包含三部分：
 * 1. 纯数学与 URL 辅助函数（零 DOM，供单测直接验证）；
 * 2. 全视图统一头像填充器 applyAvatarContent（无图或加载失败平滑回退首字，零 innerHTML）；
 * 3. 基于 createModal + 原生 <canvas> 的 1:1 交互剪裁弹窗 openAvatarCropperModal。
 *
 * 所有 DOM 节点经注入的 el 构造，import 期零副作用。
 */

import { createModal, createSegmented } from "../ui/index.js";

const DEFAULT_MAX_ZOOM = 5;
const STAGE_SIZE = 280;
const PREVIEW_SIZE = 72;
const EXPORT_SIZE = 256;

function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

// ---------------------------------------------------------------------------
// 1. 纯数学与 URL 辅助函数（零 DOM）
// ---------------------------------------------------------------------------

/** 计算能完全覆盖正方形剪裁框的最小缩放比；非法非正尺寸返回 1。 */
export function computeCoverScale(imgW, imgH, viewportSize) {
  if (
    !Number.isFinite(imgW) ||
    !Number.isFinite(imgH) ||
    !Number.isFinite(viewportSize) ||
    imgW <= 0 ||
    imgH <= 0 ||
    viewportSize <= 0
  ) {
    return 1;
  }
  return Math.max(viewportSize / imgW, viewportSize / imgH);
}

/** 钳制剪裁变换：缩放比在 [minScale, minScale * maxZoom] 内，平移保证不露白。 */
export function clampCropTransform({
  imgW,
  imgH,
  viewportSize,
  scale,
  offsetX = 0,
  offsetY = 0,
  maxZoom = DEFAULT_MAX_ZOOM,
}) {
  const minScale = computeCoverScale(imgW, imgH, viewportSize);
  const safeMaxZoom = Number.isFinite(maxZoom) && maxZoom >= 1 ? maxZoom : DEFAULT_MAX_ZOOM;
  const maxScale = minScale * safeMaxZoom;
  const clampedScale = clamp(Number.isFinite(scale) ? scale : minScale, minScale, maxScale);
  const validDims =
    Number.isFinite(imgW) &&
    Number.isFinite(imgH) &&
    Number.isFinite(viewportSize) &&
    imgW > 0 &&
    imgH > 0 &&
    viewportSize > 0;
  const maxOffsetX = validDims ? Math.max(0, (imgW * clampedScale - viewportSize) / 2) : 0;
  const maxOffsetY = validDims ? Math.max(0, (imgH * clampedScale - viewportSize) / 2) : 0;
  return {
    scale: clampedScale,
    minScale,
    maxScale,
    offsetX: clamp(Number.isFinite(offsetX) ? offsetX : 0, -maxOffsetX, maxOffsetX),
    offsetY: clamp(Number.isFinite(offsetY) ? offsetY : 0, -maxOffsetY, maxOffsetY),
  };
}

/** 由当前视口变换算出源图精确剪裁矩形 { sx, sy, sw, sh }，保证不越界。 */
export function computeSourceCropRect({
  imgW,
  imgH,
  viewportSize,
  scale,
  offsetX = 0,
  offsetY = 0,
}) {
  if (
    !Number.isFinite(imgW) ||
    !Number.isFinite(imgH) ||
    !Number.isFinite(viewportSize) ||
    imgW <= 0 ||
    imgH <= 0 ||
    viewportSize <= 0
  ) {
    return { sx: 0, sy: 0, sw: 0, sh: 0 };
  }
  const minScale = computeCoverScale(imgW, imgH, viewportSize);
  const maxZoom = Number.isFinite(scale) && minScale > 0 && scale / minScale > DEFAULT_MAX_ZOOM
    ? scale / minScale
    : DEFAULT_MAX_ZOOM;
  const t = clampCropTransform({ imgW, imgH, viewportSize, scale, offsetX, offsetY, maxZoom });
  const sw = clamp(viewportSize / t.scale, 0, imgW);
  const sh = clamp(viewportSize / t.scale, 0, imgH);
  const sx = clamp((imgW - sw) / 2 - t.offsetX / t.scale, 0, Math.max(0, imgW - sw));
  const sy = clamp((imgH - sh) / 2 - t.offsetY / t.scale, 0, Math.max(0, imgH - sh));
  return { sx, sy, sw, sh };
}

/** 根据角色 ID 与导出 MIME 生成安全头像文件名。 */
export function avatarFilenameFor(characterId, mimeType) {
  const safeId = String(characterId ?? "").trim().replace(/[^a-zA-Z0-9_-]/g, "_") || "avatar";
  if (mimeType === "image/png") return `${safeId}.png`;
  if (mimeType === "image/jpeg") return `${safeId}.jpg`;
  return `${safeId}.webp`;
}

/** 构造世界包头像 URL；filename 为空时返回 null。 */
export function worldAvatarUrl(setId, filename, cacheBust) {
  if (typeof setId !== "string" || setId === "") return null;
  if (typeof filename !== "string" || filename.trim() === "") return null;
  const base = `/api/worlds/${encodeURIComponent(setId)}/avatars/${encodeURIComponent(filename.trim())}`;
  if (cacheBust === undefined || cacheBust === null || String(cacheBust) === "") return base;
  return `${base}?v=${encodeURIComponent(String(cacheBust))}`;
}

/** 构造当前活跃会话隔离头像 URL（缺失回退世界包）；filename 为空时返回 null。 */
export function sessionAvatarUrl(filename, runId) {
  if (typeof filename !== "string" || filename.trim() === "") return null;
  const base = `/api/session/assets/avatars/${encodeURIComponent(filename.trim())}`;
  const run = runId !== undefined && runId !== null ? String(runId) : "";
  return run === "" ? base : `${base}?run=${encodeURIComponent(run)}`;
}

// ---------------------------------------------------------------------------
// 2. 全视图统一头像内容渲染器
// ---------------------------------------------------------------------------

/**
 * 填充头像容器内容：有 avatarUrl 时挂载 <img>（失败自动回退首字），无图时直接显示首字。
 * 兼容精简 fake DOM（无 classList 也能安全运行）。
 */
export function applyAvatarContent(container, { el, avatarUrl, fallbackChar, alt = "" }) {
  if (!container) return null;
  const fallback = typeof fallbackChar === "string" && fallbackChar !== "" ? fallbackChar : "?";
  container.textContent = "";
  container.classList?.remove?.("is-image");

  if (typeof avatarUrl === "string" && avatarUrl.trim() !== "") {
    const img = el("img", "of-avatar-img");
    img.src = avatarUrl;
    img.alt = alt;
    img.loading = "lazy";
    img.decoding = "async";
    img.onerror = () => {
      img.remove?.();
      container.textContent = fallback;
      container.classList?.remove?.("is-image");
    };
    container.classList?.add?.("is-image");
    container.appendChild(img);
    return img;
  }

  container.textContent = fallback;
  return null;
}

// ---------------------------------------------------------------------------
// 3. 原生 <canvas> 1:1 交互剪裁弹窗
// ---------------------------------------------------------------------------

/** 读取画布遮罩颜色（优先复用 tokens.css 的 --of-bg-scrim）。 */
function resolveCanvasScrimColor(canvas) {
  try {
    const win = globalThis.window;
    if (win && typeof win.getComputedStyle === "function" && canvas) {
      const value = win.getComputedStyle(canvas).getPropertyValue("--of-bg-scrim").trim();
      if (value) return value;
    }
  } catch {
    // 忽略读取异常
  }
  return "rgba(15, 23, 42, 0.45)";
}

/** 读取画布边框高亮颜色（优先复用 --of-border-strong / --of-accent）。 */
function resolveCanvasGuideColor(canvas) {
  try {
    const win = globalThis.window;
    if (win && typeof win.getComputedStyle === "function" && canvas) {
      const value = win.getComputedStyle(canvas).getPropertyValue("--of-border-surface").trim()
        || win.getComputedStyle(canvas).getPropertyValue("--of-bg-surface").trim();
      if (value) return value;
    }
  } catch {
    // 忽略读取异常
  }
  return "rgba(255, 255, 255, 0.85)";
}

/** 配置高分屏 canvas 逻辑尺寸并返回 2D 绘图上下文。 */
function setupHiDpiCanvas(canvas, logicalSize) {
  const rawDpr = globalThis.window?.devicePixelRatio;
  const dpr = typeof rawDpr === "number" && Number.isFinite(rawDpr) && rawDpr > 0 ? Math.min(rawDpr, 3) : 1;
  canvas.width = Math.round(logicalSize * dpr);
  canvas.height = Math.round(logicalSize * dpr);
  if (canvas.style) {
    canvas.style.width = `${logicalSize}px`;
    canvas.style.height = `${logicalSize}px`;
  }
  const ctx = typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
  if (ctx && typeof ctx.setTransform === "function") {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  return ctx;
}

/**
 * 打开原生 <canvas> 1:1 交互头像剪裁弹窗。
 *
 * @param {object} options
 * @param {Function} options.el DOM 创建函数
 * @param {Function} [options.trackModal] 可选弹窗生命周期登记函数
 * @param {string} options.characterId 角色 ID
 * @param {string} [options.characterName] 角色名（标题展示）
 * @param {(payload: { filename: string, mimeType: string, dataBase64: string }) => Promise<any>} options.onConfirm
 * @param {string} [options.confirmLabel] 确认按钮文案（默认「确认剪裁并上传」）
 * @param {() => void} [options.onClose] 弹窗关闭回调（含取消与确认后关闭）
 * @param {any} [options.doc] 文档对象（测试可注入）
 * @param {any} [options.triggerEl] 触发按钮（关闭后恢复焦点）
 */
export function openAvatarCropperModal({
  el,
  trackModal,
  characterId,
  characterName,
  onConfirm,
  confirmLabel,
  onClose,
  doc,
  triggerEl,
}) {
  const scope = doc ?? (typeof globalThis === "object" ? globalThis.document : undefined);
  const titleLabel = characterName && String(characterName).trim() !== "" ? String(characterName).trim() : characterId;
  const confirmText =
    typeof confirmLabel === "string" && confirmLabel.trim() !== "" ? confirmLabel.trim() : "确认剪裁并上传";

  let loadedImage = null;
  let imgW = 0;
  let imgH = 0;
  let transform = { scale: 1, minScale: 1, maxScale: DEFAULT_MAX_ZOOM, offsetX: 0, offsetY: 0 };
  let previewShape = "circle";
  let submitting = false;
  let activePointerId = null;
  let lastPointerX = 0;
  let lastPointerY = 0;

  // ---- 顶部选图工具栏 ----
  const root = el("div", "avatar-cropper");
  const top = el("div", "avatar-cropper__top");
  const fileInput = el("input", "avatar-cropper__file-input");
  fileInput.type = "file";
  fileInput.accept = "image/png,image/jpeg,image/webp";
  fileInput.hidden = true;
  fileInput.setAttribute?.("aria-label", "选择头像图片文件");

  const chooseBtn = el("button", "of-btn of-btn--secondary of-btn--sm", "选择本地图片");
  chooseBtn.type = "button";
  chooseBtn.onclick = () => {
    if (submitting) return;
    fileInput.value = "";
    fileInput.click?.();
  };

  const hint = el("span", "avatar-cropper__hint", "支持 PNG / JPEG / WebP，导出 256×256 头像");
  top.append(chooseBtn, fileInput, hint);

  // ---- 内联错误条 ----
  const errorBox = el("div", "avatar-cropper__error");
  errorBox.setAttribute?.("role", "alert");
  errorBox.hidden = true;
  const setError = (message) => {
    const text = typeof message === "string" ? message.trim() : "";
    errorBox.textContent = text;
    errorBox.hidden = text === "";
  };

  // ---- 中央交互舞台与右侧小预览 ----
  const main = el("div", "avatar-cropper__main");
  const stage = el("div", "avatar-cropper__stage");
  const stageCanvas = el("canvas", "avatar-cropper__canvas");
  stageCanvas.setAttribute?.("aria-label", "头像剪裁画布");
  const stageCtx = setupHiDpiCanvas(stageCanvas, STAGE_SIZE);

  const emptyState = el("div", "avatar-cropper__empty", "点击上方「选择本地图片」开始剪裁");
  stage.append(stageCanvas, emptyState);

  const side = el("div", "avatar-cropper__side");
  const previewWrap = el("div", "avatar-cropper__preview-wrap");
  const previewLabel = el("span", "avatar-cropper__preview-label", "预览");
  const previewCanvas = el("canvas", "avatar-cropper__preview is-circle");
  previewCanvas.setAttribute?.("aria-label", "头像实时预览");
  const previewCtx = setupHiDpiCanvas(previewCanvas, PREVIEW_SIZE);
  previewWrap.append(previewLabel, previewCanvas);

  const shapeSeg = createSegmented({
    el,
    items: [
      { value: "circle", label: "圆形预览" },
      { value: "square", label: "方形预览" },
    ],
    value: previewShape,
    ariaLabel: "预览裁切形状",
    onChange: (next) => {
      previewShape = next === "square" ? "square" : "circle";
      previewCanvas.classList?.toggle?.("is-circle", previewShape === "circle");
      previewCanvas.classList?.toggle?.("is-square", previewShape === "square");
      redraw();
    },
  });

  const caption = el("div", "avatar-cropper__caption", "导出始终为 256×256 正方形，展示端按圆角裁切。");
  side.append(previewWrap, shapeSeg.root, caption);
  main.append(stage, side);

  // ---- 缩放控制条 ----
  const controls = el("div", "avatar-cropper__controls");
  const zoomLabel = el("span", "avatar-cropper__zoom-label", "缩放");
  const zoomSlider = el("input", "avatar-cropper__zoom");
  zoomSlider.type = "range";
  zoomSlider.min = "1";
  zoomSlider.max = String(DEFAULT_MAX_ZOOM);
  zoomSlider.step = "0.01";
  zoomSlider.value = "1";
  zoomSlider.disabled = true;
  zoomSlider.setAttribute?.("aria-label", "头像缩放倍率");

  const zoomValue = el("span", "avatar-cropper__zoom-value", "100%");
  const resetBtn = el("button", "of-btn of-btn--secondary of-btn--sm", "重置居中");
  resetBtn.type = "button";
  resetBtn.disabled = true;
  controls.append(zoomLabel, zoomSlider, zoomValue, resetBtn);

  root.append(top, errorBox, main, controls);

  // ---- 底部按钮 ----
  const cancelBtn = el("button", "of-btn of-btn--secondary", "取消");
  cancelBtn.type = "button";
  const confirmBtn = el("button", "of-btn of-btn--primary", confirmText);
  confirmBtn.type = "button";
  confirmBtn.disabled = true;

  const modal = createModal({
    el,
    title: `剪裁头像 · ${titleLabel}`,
    body: root,
    footer: [cancelBtn, confirmBtn],
    size: "md",
    doc: scope,
    triggerEl,
    onClose: () => {
      activePointerId = null;
      if (typeof onClose === "function") onClose();
    },
  });
  modal.box.classList?.add?.("avatar-cropper-modal");

  function syncZoomControls() {
    const ratio = transform.minScale > 0 ? transform.scale / transform.minScale : 1;
    zoomSlider.value = ratio.toFixed(2);
    zoomValue.textContent = `${Math.round(ratio * 100)}%`;
  }

  function redraw() {
    if (stageCtx) {
      stageCtx.clearRect(0, 0, STAGE_SIZE, STAGE_SIZE);
      if (loadedImage) {
        const drawW = imgW * transform.scale;
        const drawH = imgH * transform.scale;
        const drawX = (STAGE_SIZE - drawW) / 2 + transform.offsetX;
        const drawY = (STAGE_SIZE - drawH) / 2 + transform.offsetY;
        stageCtx.drawImage(loadedImage, drawX, drawY, drawW, drawH);

        // 遮罩提示（仅圆形预览叠加暗化圆环，方形预览保留边框引导）
        if (previewShape === "circle") {
          stageCtx.save();
          stageCtx.fillStyle = resolveCanvasScrimColor(stageCanvas);
          stageCtx.beginPath();
          stageCtx.rect(0, 0, STAGE_SIZE, STAGE_SIZE);
          stageCtx.arc(STAGE_SIZE / 2, STAGE_SIZE / 2, STAGE_SIZE / 2 - 4, 0, Math.PI * 2, true);
          stageCtx.fill("evenodd");
          stageCtx.strokeStyle = resolveCanvasGuideColor(stageCanvas);
          stageCtx.lineWidth = 1.5;
          stageCtx.beginPath();
          stageCtx.arc(STAGE_SIZE / 2, STAGE_SIZE / 2, STAGE_SIZE / 2 - 4, 0, Math.PI * 2);
          stageCtx.stroke();
          stageCtx.restore();
        } else {
          stageCtx.save();
          stageCtx.strokeStyle = resolveCanvasGuideColor(stageCanvas);
          stageCtx.lineWidth = 1.5;
          stageCtx.strokeRect(1, 1, STAGE_SIZE - 2, STAGE_SIZE - 2);
          stageCtx.restore();
        }
      }
    }

    if (previewCtx) {
      previewCtx.clearRect(0, 0, PREVIEW_SIZE, PREVIEW_SIZE);
      if (loadedImage) {
        const rect = computeSourceCropRect({
          imgW,
          imgH,
          viewportSize: STAGE_SIZE,
          scale: transform.scale,
          offsetX: transform.offsetX,
          offsetY: transform.offsetY,
        });
        if (rect.sw > 0 && rect.sh > 0) {
          previewCtx.drawImage(
            loadedImage,
            rect.sx,
            rect.sy,
            rect.sw,
            rect.sh,
            0,
            0,
            PREVIEW_SIZE,
            PREVIEW_SIZE,
          );
        }
      }
    }
  }

  function applyTransform(nextScale, nextOffsetX, nextOffsetY) {
    if (!loadedImage) return;
    transform = clampCropTransform({
      imgW,
      imgH,
      viewportSize: STAGE_SIZE,
      scale: nextScale,
      offsetX: nextOffsetX,
      offsetY: nextOffsetY,
      maxZoom: DEFAULT_MAX_ZOOM,
    });
    syncZoomControls();
    redraw();
  }

  function resetToCover() {
    if (!loadedImage) return;
    const minScale = computeCoverScale(imgW, imgH, STAGE_SIZE);
    applyTransform(minScale, 0, 0);
  }

  function loadSelectedFile(file) {
    if (!file) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      setError("仅支持 PNG、JPEG 或 WebP 格式图片。");
      return;
    }
    const Reader = globalThis.FileReader;
    const ImageCtor = globalThis.Image;
    if (typeof Reader !== "function" || typeof ImageCtor !== "function") {
      setError("当前环境不支持本地图片读取。");
      return;
    }
    setError("");
    const reader = new Reader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : "";
      const img = new ImageCtor();
      img.onload = () => {
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
          setError("无法读取图片尺寸，请更换其他图片。");
          return;
        }
        loadedImage = img;
        imgW = w;
        imgH = h;
        emptyState.hidden = true;
        zoomSlider.disabled = false;
        resetBtn.disabled = false;
        confirmBtn.disabled = false;
        stageCanvas.classList?.add?.("is-ready");
        resetToCover();
      };
      img.onerror = () => {
        setError("图片解码失败，请确认文件未损坏。");
      };
      img.src = dataUrl;
    };
    reader.onerror = () => {
      setError("读取本地文件失败，请重试。");
    };
    reader.readAsDataURL(file);
  }

  fileInput.addEventListener?.("change", () => {
    const file = fileInput.files?.[0];
    if (file) loadSelectedFile(file);
  });

  // 指针拖拽平移
  stageCanvas.addEventListener?.("pointerdown", (event) => {
    if (!loadedImage || submitting) return;
    activePointerId = event.pointerId;
    lastPointerX = event.clientX;
    lastPointerY = event.clientY;
    stageCanvas.setPointerCapture?.(event.pointerId);
    stageCanvas.classList?.add?.("is-dragging");
  });

  stageCanvas.addEventListener?.("pointermove", (event) => {
    if (!loadedImage || activePointerId === null || event.pointerId !== activePointerId) return;
    const dx = event.clientX - lastPointerX;
    const dy = event.clientY - lastPointerY;
    lastPointerX = event.clientX;
    lastPointerY = event.clientY;
    applyTransform(transform.scale, transform.offsetX + dx, transform.offsetY + dy);
  });

  const endDrag = (event) => {
    if (activePointerId === null || (event?.pointerId !== undefined && event.pointerId !== activePointerId)) return;
    stageCanvas.releasePointerCapture?.(activePointerId);
    activePointerId = null;
    stageCanvas.classList?.remove?.("is-dragging");
  };
  stageCanvas.addEventListener?.("pointerup", endDrag);
  stageCanvas.addEventListener?.("pointercancel", endDrag);

  // 滚轮缩放
  stageCanvas.addEventListener?.(
    "wheel",
    (event) => {
      if (!loadedImage || submitting) return;
      event.preventDefault?.();
      const factor = Math.exp(-event.deltaY * 0.0015);
      applyTransform(transform.scale * factor, transform.offsetX, transform.offsetY);
    },
    { passive: false },
  );

  // 滑块缩放
  zoomSlider.addEventListener?.("input", () => {
    if (!loadedImage || submitting) return;
    const ratio = Number(zoomSlider.value);
    if (!Number.isFinite(ratio)) return;
    applyTransform(transform.minScale * ratio, transform.offsetX, transform.offsetY);
  });

  resetBtn.onclick = () => {
    if (!loadedImage || submitting) return;
    resetToCover();
  };

  function setBusy(busy) {
    submitting = busy;
    chooseBtn.disabled = busy;
    cancelBtn.disabled = busy;
    confirmBtn.disabled = busy || !loadedImage;
    zoomSlider.disabled = busy || !loadedImage;
    resetBtn.disabled = busy || !loadedImage;
    confirmBtn.textContent = busy ? "处理中…" : confirmText;
  }

  cancelBtn.onclick = () => {
    if (submitting) return;
    modal.close();
  };

  confirmBtn.onclick = async () => {
    if (!loadedImage || submitting) return;
    if (!scope || typeof scope.createElement !== "function") {
      setError("当前环境不支持离屏 Canvas 导出。");
      return;
    }
    const exportCanvas = scope.createElement("canvas");
    exportCanvas.width = EXPORT_SIZE;
    exportCanvas.height = EXPORT_SIZE;
    const exportCtx = typeof exportCanvas.getContext === "function" ? exportCanvas.getContext("2d") : null;
    if (!exportCtx) {
      setError("无法初始化离屏绘图上下文。");
      return;
    }
    exportCtx.imageSmoothingEnabled = true;
    exportCtx.imageSmoothingQuality = "high";
    const rect = computeSourceCropRect({
      imgW,
      imgH,
      viewportSize: STAGE_SIZE,
      scale: transform.scale,
      offsetX: transform.offsetX,
      offsetY: transform.offsetY,
    });
    exportCtx.drawImage(loadedImage, rect.sx, rect.sy, rect.sw, rect.sh, 0, 0, EXPORT_SIZE, EXPORT_SIZE);

    let dataUrl = "";
    try {
      dataUrl = exportCanvas.toDataURL("image/webp", 0.9);
    } catch {
      dataUrl = "";
    }
    if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/webp")) {
      dataUrl = exportCanvas.toDataURL("image/png");
    }
    const mimeType = dataUrl.startsWith("data:image/webp") ? "image/webp" : "image/png";
    const filename = avatarFilenameFor(characterId, mimeType);

    setError("");
    setBusy(true);
    try {
      await onConfirm?.({ filename, mimeType, dataBase64: dataUrl });
      modal.close();
    } catch (err) {
      setError(err?.message ? `上传失败：${err.message}` : "头像上传失败，请重试。");
      setBusy(false);
    }
  };

  scope?.body?.appendChild?.(modal.overlay);
  if (typeof trackModal === "function") trackModal(modal.overlay);
  chooseBtn.focus?.();
  return modal;
}
