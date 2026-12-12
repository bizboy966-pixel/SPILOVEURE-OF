export type CropRect = { x: number; y: number; width: number; height: number };
export type CropRatio = "original" | "square" | "portrait" | "wide" | "free";
export type OverlayTextStyle = "classic" | "light" | "italic" | "serif" | "mono" | "heavy" | "rounded";
export type BrushStyle = "thin" | "medium" | "thick" | "blur";
export type MediaStroke = { color: string; width: number; style?: BrushStyle; points: { x: number; y: number }[] };
export type MediaSticker = { key: string; url?: string; emoji?: string; x: number; y: number; size: number };

export const BRUSH_STYLES: { value: BrushStyle; label: string; width: number }[] = [
  { value: "thin", label: "Fin", width: 0.004 },
  { value: "medium", label: "Moyen", width: 0.009 },
  { value: "thick", label: "Épais", width: 0.018 },
  { value: "blur", label: "Flou", width: 0.034 },
];
export type MediaEdit = {
  rotation: number;
  mirrored: boolean;
  ratio: CropRatio;
  crop: CropRect;
  filter: string;
  overlayText: string;
  overlayColor: string;
  overlayX: number;
  overlayY: number;
  overlaySize: number;
  overlayAlign: CanvasTextAlign;
  overlayStyle: OverlayTextStyle;
  overlayBackground: boolean;
  strokes: MediaStroke[];
  stickers: MediaSticker[];
};

export const TEXT_STYLES: {
  value: OverlayTextStyle;
  label: string;
  family: string;
  weight: "400" | "600" | "700" | "800" | "900";
  italic?: boolean;
}[] = [
  { value: "classic", label: "Classique", family: "system-ui, sans-serif", weight: "700" },
  { value: "light", label: "Léger", family: "system-ui, sans-serif", weight: "400" },
  { value: "italic", label: "Italique", family: "Georgia, serif", weight: "600", italic: true },
  { value: "serif", label: "Sérif", family: "Georgia, serif", weight: "700" },
  { value: "mono", label: "Mono", family: "ui-monospace, monospace", weight: "700" },
  { value: "heavy", label: "Gras", family: "Impact, system-ui, sans-serif", weight: "900" },
  { value: "rounded", label: "Arrondi", family: '"Trebuchet MS", system-ui, sans-serif', weight: "700" },
];

export const TEXT_SPECTRUM_COLORS = [
  "#111111", "#ffffff", "#ff3b30", "#ff9500", "#ffcc00",
  "#34c759", "#00c7be", "#007aff", "#5856d6", "#af52de", "#ff2d55",
];

export function overlayFontSpec(style: OverlayTextStyle) {
  return TEXT_STYLES.find(item => item.value === style) || TEXT_STYLES[0];
}

export function colorFromSpectrum(ratio: number): string {
  const clamped = Math.max(0, Math.min(1, ratio));
  const scaled = clamped * (TEXT_SPECTRUM_COLORS.length - 1);
  const low = Math.floor(scaled);
  const high = Math.min(TEXT_SPECTRUM_COLORS.length - 1, low + 1);
  const t = scaled - low;
  const parse = (hex: string) => [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
  const a = parse(TEXT_SPECTRUM_COLORS[low]);
  const b = parse(TEXT_SPECTRUM_COLORS[high]);
  const mix = (i: number) => Math.round(a[i] + (b[i] - a[i]) * t).toString(16).padStart(2, "0");
  return `#${mix(0)}${mix(1)}${mix(2)}`;
}

export const FULL_CROP: CropRect = { x: 0, y: 0, width: 1, height: 1 };
export const CROP_RATIOS: { value: CropRatio; label: string }[] = [
  { value: "original", label: "Original" },
  { value: "square", label: "1:1" },
  { value: "portrait", label: "4:5" },
  { value: "wide", label: "16:9" },
  { value: "free", label: "Libre" },
];

const PRESET_RATIO: Partial<Record<CropRatio, number>> = {
  square: 1,
  portrait: 4 / 5,
  wide: 16 / 9,
};

export function rotatedDimensions(width: number, height: number, rotation: number): { width: number; height: number } {
  return Math.abs(rotation % 180) === 90 ? { width: height, height: width } : { width, height };
}

export function cropAspect(crop: CropRect, width: number, height: number, rotation: number): number {
  const oriented = rotatedDimensions(width, height, rotation);
  return Math.max(0.001, (crop.width * oriented.width) / Math.max(0.001, crop.height * oriented.height));
}

export function cropForRatio(sourceAspect: number, ratio: CropRatio): CropRect {
  const target = ratio === "original" ? sourceAspect : PRESET_RATIO[ratio];
  if (!target) return FULL_CROP;
  const normalizedRatio = target / Math.max(0.001, sourceAspect);
  if (normalizedRatio >= 1) {
    const height = 1 / normalizedRatio;
    return { x: 0, y: (1 - height) / 2, width: 1, height };
  }
  const width = normalizedRatio;
  return { x: (1 - width) / 2, y: 0, width, height: 1 };
}

export type CropHandle = "move" | "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

export function moveCropRect(crop: CropRect, dx: number, dy: number): CropRect {
  return {
    ...crop,
    x: Math.max(0, Math.min(1 - crop.width, crop.x + dx)),
    y: Math.max(0, Math.min(1 - crop.height, crop.y + dy)),
  };
}

export function zoomCropRect(
  crop: CropRect,
  scale: number,
  sourceAspect: number,
  targetAspect?: number,
  focusX = crop.x + crop.width / 2,
  focusY = crop.y + crop.height / 2,
): CropRect {
  const minSize = 0.035;
  const normalizedRatio = targetAspect ? targetAspect / Math.max(0.001, sourceAspect) : undefined;
  let factor = 1 / Math.max(0.05, Math.min(20, scale));
  const minFactor = Math.max(minSize / crop.width, minSize / crop.height);
  const maxFactor = Math.min(1 / crop.width, 1 / crop.height);
  factor = Math.max(minFactor, Math.min(maxFactor, factor));

  let width = crop.width * factor;
  let height = crop.height * factor;
  if (normalizedRatio) {
    if (width / height > normalizedRatio) width = height * normalizedRatio;
    else height = width / normalizedRatio;
    if (width > 1) {
      width = 1;
      height = 1 / normalizedRatio;
    }
    if (height > 1) {
      height = 1;
      width = normalizedRatio;
    }
  }

  const relativeFocusX = (focusX - crop.x) / crop.width;
  const relativeFocusY = (focusY - crop.y) / crop.height;
  const x = Math.max(0, Math.min(1 - width, focusX - relativeFocusX * width));
  const y = Math.max(0, Math.min(1 - height, focusY - relativeFocusY * height));
  return { x, y, width, height };
}

export function resizeCropRect(
  crop: CropRect,
  handle: Exclude<CropHandle, "move">,
  dx: number,
  dy: number,
  sourceAspect: number,
  targetAspect?: number,
): CropRect {
  const leftSide = handle.includes("w");
  const rightSide = handle.includes("e");
  const topSide = handle.includes("n");
  const bottomSide = handle.includes("s");
  const corner = (leftSide || rightSide) && (topSide || bottomSide);
  const fixedRatio = targetAspect ? targetAspect / Math.max(0.001, sourceAspect) : undefined;
  const minSize = 0.035;
  let left = crop.x;
  let right = crop.x + crop.width;
  let top = crop.y;
  let bottom = crop.y + crop.height;

  if (corner && fixedRatio) {
    const anchorX = leftSide ? right : left;
    const anchorY = topSide ? bottom : top;
    const movedX = Math.max(0, Math.min(1, (leftSide ? left : right) + dx));
    const movedY = Math.max(0, Math.min(1, (topSide ? top : bottom) + dy));
    let width = Math.max(0, leftSide ? anchorX - movedX : movedX - anchorX);
    let height = Math.max(0, topSide ? anchorY - movedY : movedY - anchorY);
    if (width / Math.max(height, 0.0001) > fixedRatio) height = width / fixedRatio;
    else width = height * fixedRatio;
    const maxWidth = leftSide ? anchorX : 1 - anchorX;
    const maxHeight = topSide ? anchorY : 1 - anchorY;
    width = Math.min(width, maxWidth, maxHeight * fixedRatio);
    height = width / fixedRatio;
    if (width < minSize || height < minSize) {
      width = Math.min(maxWidth, maxHeight * fixedRatio, Math.max(minSize, minSize * fixedRatio));
      height = width / fixedRatio;
    }
    left = leftSide ? anchorX - width : anchorX;
    right = leftSide ? anchorX : anchorX + width;
    top = topSide ? anchorY - height : anchorY;
    bottom = topSide ? anchorY : anchorY + height;
  } else if (fixedRatio && (leftSide || rightSide || topSide || bottomSide)) {
    if (leftSide || rightSide) {
      const anchorX = leftSide ? right : left;
      let width = Math.max(minSize, Math.abs((leftSide ? left : right) + dx - anchorX));
      const centerY = (top + bottom) / 2;
      let height = width / fixedRatio;
      const maxWidth = leftSide ? anchorX : 1 - anchorX;
      height = Math.min(height, 2 * centerY, 2 * (1 - centerY), maxWidth / fixedRatio);
      width = height * fixedRatio;
      left = leftSide ? anchorX - width : anchorX;
      right = leftSide ? anchorX : anchorX + width;
      top = centerY - height / 2;
      bottom = centerY + height / 2;
    } else {
      const anchorY = topSide ? bottom : top;
      let height = Math.max(minSize, Math.abs((topSide ? top : bottom) + dy - anchorY));
      const centerX = (left + right) / 2;
      let width = height * fixedRatio;
      height = Math.min(height, 2 * centerX, 2 * (1 - centerX), (topSide ? anchorY : 1 - anchorY));
      width = height * fixedRatio;
      left = centerX - width / 2;
      right = centerX + width / 2;
      top = topSide ? anchorY - height : anchorY;
      bottom = topSide ? anchorY : anchorY + height;
    }
  } else {
    if (leftSide) left = Math.max(0, Math.min(right - minSize, left + dx));
    if (rightSide) right = Math.min(1, Math.max(left + minSize, right + dx));
    if (topSide) top = Math.max(0, Math.min(bottom - minSize, top + dy));
    if (bottomSide) bottom = Math.min(1, Math.max(top + minSize, bottom + dy));
  }

  left = Math.max(0, Math.min(1 - minSize, left));
  top = Math.max(0, Math.min(1 - minSize, top));
  right = Math.max(left + minSize, Math.min(1, right));
  bottom = Math.max(top + minSize, Math.min(1, bottom));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function wrapText(context: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.trim().split(/\s+/)) {
    const candidate = line ? `${line} ${word}` : word;
    if (line && context.measureText(candidate).width > maxWidth) {
      lines.push(line);
      line = word;
    } else line = candidate;
  }
  if (line) lines.push(line);
  return lines;
}

export function paintEditedCanvas(
  context: CanvasRenderingContext2D,
  image: HTMLImageElement,
  edit: MediaEdit,
  crop: CropRect,
  width: number,
  height: number,
  includeAnnotations: boolean,
  stickerImages: Record<string, HTMLImageElement> = {},
  includeText = true,
): void {
  const sourceWidth = image.naturalWidth;
  const sourceHeight = image.naturalHeight;
  const oriented = rotatedDimensions(sourceWidth, sourceHeight, edit.rotation);
  const scaleX = width / Math.max(1, crop.width * oriented.width);
  const scaleY = height / Math.max(1, crop.height * oriented.height);
  const cropLeftFromCenter = -oriented.width / 2 + crop.x * oriented.width;
  const cropTopFromCenter = -oriented.height / 2 + crop.y * oriented.height;

  context.clearRect(0, 0, width, height);
  context.save();
  context.filter = edit.filter || "none";
  context.translate(-cropLeftFromCenter * scaleX, -cropTopFromCenter * scaleY);
  context.scale(scaleX, scaleY);
  context.rotate(edit.rotation * Math.PI / 180);
  context.scale(edit.mirrored ? -1 : 1, 1);
  context.drawImage(image, -sourceWidth / 2, -sourceHeight / 2, sourceWidth, sourceHeight);
  context.restore();
  context.filter = "none";

  if (!includeAnnotations) return;
  edit.strokes.forEach(stroke => {
    if (stroke.points.length < 2) return;
    if (stroke.style === "blur") {
      const cell = Math.max(6, Math.round(Math.min(width, height) * 0.022));
      const radius = Math.max(cell, Math.round(width * stroke.width * 0.65));
      const painted = new Set<string>();
      const sample = (px: number, py: number) => {
        const startX = Math.max(0, Math.floor((px - radius) / cell) * cell);
        const endX = Math.min(width - 1, Math.floor((px + radius) / cell) * cell);
        const startY = Math.max(0, Math.floor((py - radius) / cell) * cell);
        const endY = Math.min(height - 1, Math.floor((py + radius) / cell) * cell);
        for (let bx = startX; bx <= endX; bx += cell) {
          for (let by = startY; by <= endY; by += cell) {
            const dx = bx + cell / 2 - px;
            const dy = by + cell / 2 - py;
            if (dx * dx + dy * dy > radius * radius) continue;
            const cellKey = `${bx},${by}`;
            if (painted.has(cellKey)) continue;
            painted.add(cellKey);
            let fill = "rgba(180,192,208,0.85)";
            if (typeof context.getImageData === "function") {
              try {
                const pixel = context.getImageData(
                  Math.min(width - 1, bx + Math.floor(cell / 2)),
                  Math.min(height - 1, by + Math.floor(cell / 2)),
                  1,
                  1,
                ).data;
                fill = `rgb(${pixel[0]},${pixel[1]},${pixel[2]})`;
              } catch { /* fallback color */ }
            }
            context.fillStyle = fill;
            context.fillRect(bx, by, cell, cell);
          }
        }
      };
      for (let i = 1; i < stroke.points.length; i++) {
        const a = stroke.points[i - 1];
        const b = stroke.points[i];
        const steps = Math.max(1, Math.ceil(Math.hypot((b.x - a.x) * width, (b.y - a.y) * height) / Math.max(4, cell / 2)));
        for (let s = 0; s <= steps; s++) {
          const t = s / steps;
          sample((a.x + (b.x - a.x) * t) * width, (a.y + (b.y - a.y) * t) * height);
        }
      }
      return;
    }
    context.save();
    context.beginPath();
    context.moveTo(stroke.points[0].x * width, stroke.points[0].y * height);
    stroke.points.slice(1).forEach(point => context.lineTo(point.x * width, point.y * height));
    context.lineWidth = Math.max(1, width * stroke.width);
    context.lineCap = "round";
    context.lineJoin = "round";
    context.strokeStyle = stroke.color;
    if (stroke.style === "thick") context.globalAlpha = 0.82;
    context.stroke();
    context.restore();
  });

  if (includeText && edit.overlayText.trim()) {
    const fontSize = Math.max(12, height * edit.overlaySize);
    const fontSpec = overlayFontSpec(edit.overlayStyle);
    context.font = `${fontSpec.italic ? "italic " : ""}${fontSpec.weight} ${fontSize}px ${fontSpec.family}`;
    context.textAlign = edit.overlayAlign;
    context.textBaseline = "middle";
    context.lineJoin = "round";
    context.lineWidth = Math.max(1, fontSize * .11);
    context.strokeStyle = "rgba(0,0,0,.76)";
    context.fillStyle = edit.overlayColor;
    const maxTextWidth = width * .84;
    const lines = wrapText(context, edit.overlayText, maxTextWidth);
    const lineHeight = fontSize * 1.18;
    const centerY = edit.overlayY * height;
    const anchorX = edit.overlayX * width;
    if (edit.overlayBackground) {
      const textWidth = Math.max(1, ...lines.map(line => context.measureText(line).width));
      const paddingX = fontSize * .34;
      const paddingY = fontSize * .18;
      const backgroundWidth = Math.min(width * .92, textWidth + paddingX * 2);
      const backgroundLeft = edit.overlayAlign === "center"
        ? anchorX - backgroundWidth / 2
        : edit.overlayAlign === "right" ? anchorX - backgroundWidth : anchorX;
      const backgroundTop = centerY - ((lines.length - 1) * lineHeight) / 2 - fontSize / 2 - paddingY;
      context.save();
      context.fillStyle = "rgba(0,0,0,.56)";
      context.beginPath();
      if (typeof context.roundRect === "function") {
        context.roundRect(backgroundLeft, backgroundTop, backgroundWidth, lineHeight * lines.length + paddingY * 2, fontSize * .16);
      } else {
        context.rect(backgroundLeft, backgroundTop, backgroundWidth, lineHeight * lines.length + paddingY * 2);
      }
      context.fill();
      context.restore();
    }
    lines.forEach((line, index) => {
      const y = centerY + (index - (lines.length - 1) / 2) * lineHeight;
      context.strokeText(line, anchorX, y, maxTextWidth);
      context.fillText(line, anchorX, y, maxTextWidth);
    });
  }

  (edit.stickers || []).forEach(sticker => {
    if (sticker.emoji) {
      const emojiSize = Math.max(20, Math.min(width, height) * sticker.size);
      context.save();
      context.font = `${emojiSize}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillText(sticker.emoji, sticker.x * width, sticker.y * height);
      context.restore();
      return;
    }
    const image = stickerImages[sticker.key];
    if (!image?.naturalWidth || !image.naturalHeight) return;
    const stickerWidth = Math.min(width, height) * sticker.size;
    const stickerHeight = stickerWidth * image.naturalHeight / image.naturalWidth;
    context.drawImage(
      image,
      sticker.x * width - stickerWidth / 2,
      sticker.y * height - stickerHeight / 2,
      stickerWidth,
      stickerHeight,
    );
  });
}

export async function makeEditedImage(
  file: File,
  edit: MediaEdit,
  hd = false,
  preloaded?: { image?: HTMLImageElement | null; stickerImages?: Record<string, HTMLImageElement> },
): Promise<File> {
  if (typeof document === "undefined") return file;
  const hasVisualEdits = edit.rotation !== 0 || edit.mirrored || edit.crop.x !== 0 || edit.crop.y !== 0
    || edit.crop.width !== 1 || edit.crop.height !== 1 || edit.filter !== "none"
    || !!edit.overlayText.trim() || edit.strokes.length > 0 || (edit.stickers || []).length > 0;
  if (!hasVisualEdits && hd) return file;

  const shouldRevoke = !preloaded?.image;
  const sourceUrl = shouldRevoke ? URL.createObjectURL(file) : "";
  try {
    const image = preloaded?.image || await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new window.Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error(`Impossible de lire ${file.name}.`));
      element.src = sourceUrl;
    });
    const oriented = rotatedDimensions(image.naturalWidth, image.naturalHeight, edit.rotation);
    const outputWidth = edit.crop.width * oriented.width;
    const outputHeight = edit.crop.height * oriented.height;
    const maxDimension = hd ? 4096 : 1600;
    if (!hasVisualEdits && Math.max(outputWidth, outputHeight) <= maxDimension) return file;
    const outputScale = Math.min(1, maxDimension / Math.max(outputWidth, outputHeight));
    const width = Math.max(1, Math.round(outputWidth * outputScale));
    const height = Math.max(1, Math.round(outputHeight * outputScale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("L’éditeur d’image n’est pas disponible.");
    const stickerImages = await Promise.all((edit.stickers || [])
      .filter((sticker): sticker is MediaSticker & { url: string } => Boolean(sticker.url))
      .map(async sticker => {
        const cached = preloaded?.stickerImages?.[sticker.key];
        if (cached?.naturalWidth) return [sticker.key, cached] as const;
        const element = await new Promise<HTMLImageElement>((resolve, reject) => {
          const stickerImage = new window.Image();
          stickerImage.crossOrigin = "anonymous";
          stickerImage.onload = () => resolve(stickerImage);
          stickerImage.onerror = () => reject(new Error("Impossible de charger un sticker."));
          stickerImage.src = sticker.url;
        });
        return [sticker.key, element] as const;
      }));
    paintEditedCanvas(context, image, edit, edit.crop, width, height, true, Object.fromEntries(stickerImages));
    const mime = file.type === "image/png" ? "image/png" : "image/jpeg";
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(value => value ? resolve(value) : reject(new Error("Impossible d’exporter l’image.")), mime, hd ? .95 : .9);
    });
    const base = file.name.replace(/\.[^.]+$/, "");
    const extension = mime === "image/png" ? ".png" : ".jpg";
    return new File([blob], `${base}-modifiee${extension}`, { type: mime, lastModified: Date.now() });
  } finally {
    if (sourceUrl) URL.revokeObjectURL(sourceUrl);
  }
}
