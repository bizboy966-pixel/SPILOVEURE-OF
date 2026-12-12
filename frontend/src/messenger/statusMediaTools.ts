export type StatusCompositionLayout = "single" | "side-by-side" | "top-bottom" | "large-left" | "large-right" | "grid";

type CropFocus = { x: number; y: number; zoom: number };

const layoutCells: Record<StatusCompositionLayout, Array<{ x: number; y: number; width: number; height: number }>> = {
  single: [{ x: 0, y: 0, width: 1, height: 1 }],
  "side-by-side": [
    { x: 0, y: 0, width: 0.5, height: 1 },
    { x: 0.5, y: 0, width: 0.5, height: 1 },
  ],
  "top-bottom": [
    { x: 0, y: 0, width: 1, height: 0.5 },
    { x: 0, y: 0.5, width: 1, height: 0.5 },
  ],
  "large-left": [
    { x: 0, y: 0, width: 0.67, height: 1 },
    { x: 0.67, y: 0, width: 0.33, height: 0.5 },
    { x: 0.67, y: 0.5, width: 0.33, height: 0.5 },
  ],
  "large-right": [
    { x: 0, y: 0, width: 0.33, height: 0.5 },
    { x: 0, y: 0.5, width: 0.33, height: 0.5 },
    { x: 0.33, y: 0, width: 0.67, height: 1 },
  ],
  grid: [
    { x: 0, y: 0, width: 0.5, height: 0.5 },
    { x: 0.5, y: 0, width: 0.5, height: 0.5 },
    { x: 0, y: 0.5, width: 0.5, height: 0.5 },
    { x: 0.5, y: 0.5, width: 0.5, height: 0.5 },
  ],
};

export function layoutCell(
  layout: StatusCompositionLayout,
  index: number,
  count: number,
): { x: number; y: number; width: number; height: number } {
  if (layout === "single" || count <= 1) return layoutCells.single[0];
  if ((layout === "large-left" || layout === "large-right") && count === 2) {
    return layout === "large-left"
      ? index === 0
        ? { x: 0, y: 0, width: 0.67, height: 1 }
        : { x: 0.67, y: 0, width: 0.33, height: 1 }
      : index === 0
        ? { x: 0, y: 0, width: 0.33, height: 1 }
        : { x: 0.33, y: 0, width: 0.67, height: 1 };
  }
  if (layout === "side-by-side" || layout === "top-bottom") {
    const cells = layoutCells[layout];
    if (count === 2) return cells[index] || cells[0];
    if (layout === "side-by-side") {
      return { x: index / count, y: 0, width: 1 / count, height: 1 };
    }
    return { x: 0, y: index / count, width: 1, height: 1 / count };
  }
  if (layout === "grid") {
    const columns = count <= 2 ? 2 : count <= 4 ? 2 : 3;
    const rows = Math.ceil(count / columns);
    return {
      x: (index % columns) / columns,
      y: Math.floor(index / columns) / rows,
      width: 1 / columns,
      height: 1 / rows,
    };
  }
  const cells = layoutCells[layout];
  if (count <= cells.length) return cells[index] || cells[cells.length - 1];
  const extraIndex = index - cells.length;
  const columns = 2;
  const rows = Math.ceil((count - cells.length) / columns);
  const base = cells[cells.length - 1];
  const extraWidth = base.width / columns;
  const extraHeight = base.height / rows;
  return {
    x: base.x + (extraIndex % columns) * extraWidth,
    y: base.y + Math.floor(extraIndex / columns) * extraHeight,
    width: extraWidth,
    height: extraHeight,
  };
}

export async function createStatusComposition(
  files: File[],
  layout: StatusCompositionLayout,
  focus: CropFocus[],
): Promise<File> {
  if (!files.length) throw new Error("Choisissez au moins une photo.");
  const canvas = document.createElement("canvas");
  canvas.width = 1080;
  canvas.height = 1920;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Impossible de préparer la composition.");
  context.fillStyle = "#05080f";
  context.fillRect(0, 0, canvas.width, canvas.height);

  const selected = files.slice(0, 6);
  const images = await Promise.all(selected.map(async (file) => {
    const bitmap = await createImageBitmap(file);
    return { file, bitmap };
  }));

  try {
    images.forEach(({ bitmap }, index) => {
      const cell = layoutCell(layout, index, images.length);
      const left = Math.round(cell.x * canvas.width);
      const top = Math.round(cell.y * canvas.height);
      const width = Math.round(cell.width * canvas.width);
      const height = Math.round(cell.height * canvas.height);
      const crop = focus[index] || { x: 0.5, y: 0.5, zoom: 1 };
      const sourceAspect = bitmap.width / bitmap.height;
      const targetAspect = width / height;
      let sourceWidth = bitmap.width;
      let sourceHeight = bitmap.height;
      if (sourceAspect > targetAspect) sourceWidth = bitmap.height * targetAspect;
      else sourceHeight = bitmap.width / targetAspect;
      sourceWidth /= Math.max(1, crop.zoom);
      sourceHeight /= Math.max(1, crop.zoom);
      const sourceX = Math.max(0, Math.min(bitmap.width - sourceWidth, crop.x * bitmap.width - sourceWidth / 2));
      const sourceY = Math.max(0, Math.min(bitmap.height - sourceHeight, crop.y * bitmap.height - sourceHeight / 2));
      context.drawImage(bitmap, sourceX, sourceY, sourceWidth, sourceHeight, left, top, width, height);
      context.strokeStyle = "#05080f";
      context.lineWidth = 8;
      context.strokeRect(left, top, width, height);
    });

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(result => result ? resolve(result) : reject(new Error("Impossible d’exporter la composition.")), "image/jpeg", 0.9);
    });
    return new File([blob], `statut-composition-${Date.now()}.jpg`, { type: "image/jpeg" });
  } finally {
    images.forEach(({ bitmap }) => bitmap.close?.());
  }
}

function wavFromAudioBuffer(buffer: AudioBuffer, startSeconds: number, durationSeconds: number): Blob {
  const startFrame = Math.max(0, Math.min(buffer.length - 1, Math.floor(startSeconds * buffer.sampleRate)));
  const frameCount = Math.max(1, Math.min(
    buffer.length - startFrame,
    Math.floor(durationSeconds * buffer.sampleRate),
  ));
  const channels = Math.min(2, buffer.numberOfChannels);
  const bytesPerSample = 2;
  const blockAlign = channels * bytesPerSample;
  const dataSize = frameCount * blockAlign;
  const bytes = new ArrayBuffer(44 + dataSize);
  const view = new DataView(bytes);
  const write = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index += 1) view.setUint8(offset + index, value.charCodeAt(index));
  };
  write(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  write(8, "WAVE");
  write(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, buffer.sampleRate, true);
  view.setUint32(28, buffer.sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  write(36, "data");
  view.setUint32(40, dataSize, true);
  let offset = 44;
  for (let frame = 0; frame < frameCount; frame += 1) {
    for (let channel = 0; channel < channels; channel += 1) {
      const sample = buffer.getChannelData(channel)[startFrame + frame] || 0;
      const clamped = Math.max(-1, Math.min(1, sample));
      view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
      offset += bytesPerSample;
    }
  }
  return new Blob([bytes], { type: "audio/wav" });
}

export async function trimAudioSegment(file: File, startSeconds: number, durationSeconds: number): Promise<File> {
  const AudioContextClass = window.AudioContext
    || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioContextClass) throw new Error("La découpe audio n’est pas prise en charge par ce navigateur.");
  const context = new AudioContextClass();
  try {
    const source = await file.arrayBuffer();
    const decoded = await context.decodeAudioData(source.slice(0));
    const available = Math.max(0, decoded.duration - startSeconds);
    const clipDuration = Math.min(durationSeconds, available);
    if (clipDuration < 1) throw new Error("Le passage choisi est trop court.");
    const blob = wavFromAudioBuffer(decoded, startSeconds, clipDuration);
    const baseName = file.name.replace(/\.[^.]+$/, "") || "audio";
    return new File([blob], `${baseName}-extrait.wav`, { type: "audio/wav" });
  } finally {
    await context.close().catch(() => undefined);
  }
}

