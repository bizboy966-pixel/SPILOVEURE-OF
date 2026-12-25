import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Modal,
  PanResponder,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { createMemoryAdapter, EmojiKeyboard } from "@softwhere-uz/react-native-emoji-keyboard";
import {
  BRUSH_STYLES,
  CROP_RATIOS,
  FULL_CROP,
  TEXT_SPECTRUM_COLORS,
  TEXT_STYLES,
  colorFromSpectrum,
  cropAspect,
  cropForRatio,
  makeEditedImage,
  moveCropRect,
  overlayFontSpec,
  paintEditedCanvas,
  resizeCropRect,
  rotatedDimensions,
  zoomCropRect,
  type BrushStyle,
  type CropHandle,
  type CropRatio,
  type MediaEdit,
  type MediaStroke,
} from "./mediaEditing";
import MediaEditorControls, { type Tool } from "./MediaEditorControls";
import StickerPickerPanel from "./StickerPickerPanel";
import { mediaComposerStyles as styles } from "./mediaComposerStyles";
import { protectedFileUrl } from "./api";
import { CHAT_FILE_LIMIT, normalizeMediaFile, validateChatFiles } from "./mediaFiles";
import type { Attachment } from "./types";
import { makeEditedVideo, videoNeedsProcessing } from "./videoEditing";
import { useBackLayer } from "./useBackNavigation";
type Props = {
  files: File[];
  stickerFiles?: Attachment[];
  visible: boolean;
  initialCaption?: string;
  allowViewOnce?: boolean;
  allowAdditionalFiles?: boolean;
  showCaption?: boolean;
  videoOutputLimitBytes?: number | null;
  confirmLabel?: string;
  confirmAccessibilityLabel?: string;
  onClose: () => void;
  onConfirm: (files: File[], caption: string, viewOnce?: boolean) => Promise<void>;
};

const composerEmojiStorage = createMemoryAdapter();
const composerEmojiTheme = {
  backdrop: "#0b1118",
  knob: "#566377",
  container: "#0b1118",
  header: "#dce6f5",
  skinTonesContainer: "#1a2433",
  category: {
    icon: "#8f9caf",
    iconActive: "#ffffff",
    container: "#0b1118",
    containerActive: "#1769e8",
  },
  search: {
    text: "#ffffff",
    placeholder: "#8f9caf",
    icon: "#8f9caf",
    background: "#182230",
  },
};
const composerEmojiTranslation = {
  recently_used: "Récents",
  favorites: "Favoris",
  smileys_emotion: "Émojis et personnes",
  people_body: "Personnes",
  animals_nature: "Animaux et nature",
  food_drink: "Nourriture",
  travel_places: "Voyages",
  activities: "Activités",
  objects: "Objets",
  symbols: "Symboles",
  flags: "Drapeaux",
  search: "Rechercher un emoji",
};

const cropHandles: Exclude<CropHandle, "move">[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
const handleLabels: Record<Exclude<CropHandle, "move">, string> = {
  nw: "Ajuster le coin supérieur gauche",
  n: "Ajuster le bord supérieur",
  ne: "Ajuster le coin supérieur droit",
  e: "Ajuster le bord droit",
  se: "Ajuster le coin inférieur droit",
  s: "Ajuster le bord inférieur",
  sw: "Ajuster le coin inférieur gauche",
  w: "Ajuster le bord gauche",
};
const blankEdit = (): MediaEdit => ({
  rotation: 0,
  mirrored: false,
  ratio: "free",
  crop: { ...FULL_CROP },
  filter: "none",
  overlayText: "",
  overlayColor: "#ffffff",
  overlayX: 0.5,
  overlayY: 0.5,
  overlaySize: 0.075,
  overlayAlign: "center",
  overlayStyle: "classic",
  overlayBackground: false,
  strokes: [],
  stickers: [],
});

const isImageFile = (file?: File) => Boolean(
  file?.type.startsWith("image/")
  || (!file?.type && /\.(jpe?g|png|gif|webp|bmp|heic|heif|avif)$/i.test(file?.name || "")),
);

const captionHeightFor = (value: string) => {
  if (!value) return 44;
  const explicitLines = value.split("\n");
  const estimatedLines = explicitLines.reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / 32)), 0);
  return Math.max(44, Math.min(92, 24 + estimatedLines * 20));
};

export default function MediaComposer({
  files,
  stickerFiles = [],
  visible,
  initialCaption = "",
  allowViewOnce = true,
  allowAdditionalFiles = true,
  showCaption = true,
  videoOutputLimitBytes = CHAT_FILE_LIMIT,
  confirmLabel,
  confirmAccessibilityLabel,
  onClose,
  onConfirm,
}: Props) {
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const [composerFiles, setComposerFiles] = useState<File[]>(files);
  const [index, setIndex] = useState(0);
  const [edits, setEdits] = useState<MediaEdit[]>([]);
  const [caption, setCaption] = useState(initialCaption);
  const [captionHeight, setCaptionHeight] = useState(() => captionHeightFor(initialCaption));
  const [viewOnce, setViewOnce] = useState(false);
  const [sending, setSending] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState("");
  const [videoPreviewError, setVideoPreviewError] = useState("");
  const [qualityNotice, setQualityNotice] = useState("");
  const [hdQuality, setHdQuality] = useState(false);
  const [editHistory, setEditHistory] = useState<MediaEdit[][]>([]);
  const [objectUrls, setObjectUrls] = useState<string[]>([]);
  const [stickerImages, setStickerImages] = useState<Record<string, HTMLImageElement>>({});
  const [previewImage, setPreviewImage] = useState<HTMLImageElement | null>(null);
  const [imageAspect, setImageAspect] = useState(0.56);
  const fallbackStageWidth = Math.max(1, Math.min(620, windowWidth));
  const fallbackStageHeight = Math.max(1, windowHeight);
  const [stageBounds, setStageBounds] = useState({ width: fallbackStageWidth, height: fallbackStageHeight });
  const [stageSize, setStageSize] = useState({ width: fallbackStageWidth, height: fallbackStageHeight });
  const [activeTool, setActiveTool] = useState<Tool>("view");
  const [stickerTab, setStickerTab] = useState<"emoji" | "stickers">("emoji");
  const [selectedStickerKey, setSelectedStickerKey] = useState<string | null>(null);
  const [spectrumRatio, setSpectrumRatio] = useState(0.1);
  const [drawSpectrumRatio, setDrawSpectrumRatio] = useState(0.1);
  const maxStageHeight = activeTool === "crop"
    ? Math.max(260, stageBounds.height)
    : Math.max(320, stageBounds.height);
  const [drawingColor, setDrawingColor] = useState("#ffffff");
  const [drawingSize, setDrawingSize] = useState(0.009);
  const [brushStyle, setBrushStyle] = useState<BrushStyle>("medium");
  const [cropSnapshot, setCropSnapshot] = useState<Pick<MediaEdit, "crop" | "ratio" | "rotation" | "mirrored"> | null>(null);
  const videoHost = useRef<View | null>(null);
  const videoElement = useRef<HTMLVideoElement | null>(null);
  const stageHost = useRef<View | null>(null);
  const previewHost = useRef<View | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingHost = useRef<View | null>(null);
  const drawingOptionsRef = useRef({ color: "#ffffff", width: 0.009, style: "medium" as BrushStyle, index: 0 });
  const spectrumHost = useRef<View | null>(null);
  const drawSpectrumHost = useRef<View | null>(null);
  const stickerDrag = useRef<{ key: string; startX: number; startY: number; clientX: number; clientY: number; moved: boolean } | null>(null);
  const cropDrag = useRef({ start: { ...FULL_CROP }, index: 0 });
  const cropGesture = useRef({
    index: 0,
    crop: { ...FULL_CROP },
    sourceAspect: 1,
    targetAspect: undefined as number | undefined,
    size: { width: 1, height: 1 },
  });
  const pinchCrop = useRef({
    active: false,
    distance: 1,
    crop: { ...FULL_CROP },
    index: 0,
    focusX: 0.5,
    focusY: 0.5,
  });
  const textDrag = useRef({ x: 0.5, y: 0.72, index: 0, size: { width: 1, height: 1 } });
  const textGesture = useRef({
    active: false,
    x: 0.5,
    y: 0.72,
    index: 0,
    size: { width: 1, height: 1 },
  });
  const stickerObjectUrls = useRef(new Set<string>());
  const initialCaptionOnOpen = useRef(initialCaption);
  useBackLayer(visible, () => { if (!sending && !downloading) onClose(); });

  const currentFile = composerFiles[index];
  const currentEdit = useMemo(() => edits[index] || blankEdit(), [edits, index]);
  const isImage = isImageFile(currentFile);
  const isVideo = !!currentFile?.type.startsWith("video/");
  const canUseViewOnce = allowViewOnce && composerFiles.length > 0
    && composerFiles.every(file => file.type.startsWith("image/") || file.type.startsWith("audio/"));
  const sourceWidth = previewImage?.naturalWidth || imageAspect;
  const sourceHeight = previewImage?.naturalHeight || 1;
  const sourceDimensions = rotatedDimensions(sourceWidth, sourceHeight, currentEdit.rotation);
  const sourceAspect = sourceDimensions.width / sourceDimensions.height;
  const displayAspect = activeTool === "crop"
    ? sourceAspect
    : cropAspect(currentEdit.crop, sourceWidth, sourceHeight, currentEdit.rotation);
  const effectiveBoundsWidth = stageBounds.width > 1 ? stageBounds.width : fallbackStageWidth;
  const effectiveBoundsHeight = stageBounds.height > 1 ? stageBounds.height : fallbackStageHeight;
  const stageWidth = Math.max(1, Math.min(effectiveBoundsWidth, effectiveBoundsHeight * displayAspect));
  const stageHeight = Math.max(1, Math.min(effectiveBoundsHeight, stageWidth / displayAspect));
  const fileObjectUrl = objectUrls[index];

  useEffect(() => {
    if (!visible) return;
    initialCaptionOnOpen.current = initialCaption;
    setIndex(0);
    setEdits(files.map(() => blankEdit()));
    setCaption(initialCaptionOnOpen.current);
    setCaptionHeight(captionHeightFor(initialCaptionOnOpen.current));
    setViewOnce(false);
    setError("");
    setVideoPreviewError("");
    setSending(false);
    setDownloading(false);
    setImageAspect(0.56);
    setActiveTool("view");
    setCropSnapshot(null);
    // initialCaption is sampled only when the composer opens or its file set changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    setComposerFiles(files);
    setHdQuality(false);
    setEditHistory([]);
    setSelectedStickerKey(null);
    setQualityNotice("");
  }, [visible, files]);

  useEffect(() => {
    if (!visible || Platform.OS !== "web") return;
    const urls = composerFiles.map(file => URL.createObjectURL(file));
    setObjectUrls(urls);
    return () => urls.forEach(url => URL.revokeObjectURL(url));
  }, [composerFiles, visible]);

  useEffect(() => {
    if (visible) return;
    stickerObjectUrls.current.forEach(url => URL.revokeObjectURL(url));
    stickerObjectUrls.current.clear();
    setStickerImages({});
  }, [visible]);

  useEffect(() => {
    if (!visible || Platform.OS !== "web") return;
    const overlays = currentEdit.stickers || [];
    const images: HTMLImageElement[] = [];
    let alive = true;
    overlays.forEach(sticker => {
      if (!sticker.url) return;
      const image = new window.Image();
      image.crossOrigin = "anonymous";
      image.onload = () => {
        if (alive) setStickerImages(previous => ({ ...previous, [sticker.key]: image }));
      };
      image.onerror = () => {
        if (alive) setError("Impossible de charger un sticker dans l’éditeur.");
      };
      image.src = sticker.url;
      images.push(image);
    });
    return () => {
      alive = false;
      images.forEach(image => { image.onload = null; image.onerror = null; });
    };
  }, [visible, currentEdit.stickers]);

  useEffect(() => {
    setPreviewImage(null);
    if (!visible || !isImage || Platform.OS !== "web" || !currentFile) return;
    let alive = true;
    const loadSrc = (src: string) => new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new window.Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("load-failed"));
      img.src = src;
    });
    const loadWithFallback = async () => {
      if (fileObjectUrl) {
        try { return await loadSrc(fileObjectUrl); } catch { /* try next loader */ }
      }
      try {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("empty"));
          reader.onerror = () => reject(new Error("reader-failed"));
          reader.readAsDataURL(currentFile);
        });
        return await loadSrc(dataUrl);
      } catch { /* try bitmap fallback */ }
      if (typeof createImageBitmap === "function") {
        const bitmap = await createImageBitmap(currentFile);
        try {
          const canvas = document.createElement("canvas");
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
          const ctx = canvas.getContext("2d");
          if (ctx) {
            ctx.drawImage(bitmap, 0, 0);
            return await loadSrc(canvas.toDataURL("image/jpeg", 0.92));
          }
        } finally {
          bitmap.close?.();
        }
      }
      throw new Error("Impossible de lire cette image.");
    };
    void loadWithFallback().then(image => {
      if (!alive) return;
      setPreviewImage(image);
      setImageAspect(image.naturalWidth / Math.max(1, image.naturalHeight));
      setError("");
    }).catch(() => {
      if (alive) setError("Impossible de lire cette image.");
    });
    return () => { alive = false; };
  }, [visible, isImage, currentFile, fileObjectUrl]);

  useEffect(() => {
    const host = videoHost.current as unknown as HTMLElement | null;
    if (!visible || !isVideo || Platform.OS !== "web" || !host || !fileObjectUrl) return;
    const video = document.createElement("video");
    let alive = true;
    video.onloadedmetadata = () => {
      if (!alive) return;
      setImageAspect(video.videoWidth / Math.max(1, video.videoHeight));
      setVideoPreviewError("");
    };
    video.onerror = () => setVideoPreviewError(
      "Ce format vidéo ne peut pas être lu par ce navigateur. Vous pouvez tout de même envoyer le fichier original.",
    );
    video.controls = true;
    video.preload = "metadata";
    video.playsInline = true;
    video.style.width = "100%";
    video.style.height = "100%";
    video.style.maxHeight = `${maxStageHeight}px`;
    video.style.objectFit = "contain";
    video.style.backgroundColor = "#080d15";
    host.replaceChildren(video);
    videoElement.current = video;
    video.src = fileObjectUrl;
    return () => {
      alive = false;
      video.onerror = null;
      video.onloadedmetadata = null;
      video.pause();
      video.removeAttribute("src");
      video.load();
      if (videoElement.current === video) videoElement.current = null;
      host.replaceChildren();
    };
  }, [visible, isVideo, fileObjectUrl, maxStageHeight]);

  useEffect(() => {
    const video = videoElement.current;
    if (!visible || !isVideo || !video) return;
    const crop = currentEdit.crop;
    video.style.objectFit = activeTool === "crop" ? "contain" : "cover";
    video.style.objectPosition = activeTool === "crop"
      ? "50% 50%"
      : `${crop.width >= 1 ? 50 : Math.max(0, Math.min(100, crop.x / (1 - crop.width) * 100))}% ${crop.height >= 1 ? 50 : Math.max(0, Math.min(100, crop.y / (1 - crop.height) * 100))}%`;
    video.style.transform = "none";
  }, [visible, isVideo, activeTool, currentEdit.crop, stageSize]);

  useEffect(() => {
    const host = previewHost.current as unknown as HTMLElement | null;
    if (!visible || !isImage || Platform.OS !== "web" || !host || !previewImage) {
      if (host && previewCanvasRef.current && previewCanvasRef.current.parentNode === host) {
        previewCanvasRef.current.remove();
      }
      previewCanvasRef.current = null;
      return;
    }
    const bounds = host.getBoundingClientRect();
    const cssWidth = bounds.width > 1 ? bounds.width : stageWidth;
    const cssHeight = bounds.height > 1 ? bounds.height : stageHeight;
    if (!cssWidth || !cssHeight) return;
    const pixelRatio = window.devicePixelRatio || 1;
    const nextWidth = Math.max(1, Math.round(cssWidth * pixelRatio));
    const nextHeight = Math.max(1, Math.round(cssHeight * pixelRatio));
    let canvas = previewCanvasRef.current;
    if (!canvas || canvas.parentNode !== host) {
      canvas = document.createElement("canvas");
      canvas.style.position = "absolute";
      canvas.style.inset = "0";
      canvas.style.width = "100%";
      canvas.style.height = "100%";
      canvas.style.pointerEvents = "none";
      host.replaceChildren(canvas);
      previewCanvasRef.current = canvas;
    }
    if (canvas.width !== nextWidth || canvas.height !== nextHeight) {
      canvas.width = nextWidth;
      canvas.height = nextHeight;
    }
    const context = canvas.getContext("2d");
    if (!context) {
      setError("L’aperçu de cette image n’est pas disponible.");
      return;
    }
    paintEditedCanvas(
      context,
      previewImage,
      currentEdit,
      activeTool === "crop" ? FULL_CROP : currentEdit.crop,
      canvas.width,
      canvas.height,
      activeTool !== "crop",
      stickerImages,
      activeTool !== "text",
    );
  }, [visible, isImage, previewImage, currentEdit, activeTool, stageWidth, stageHeight, stageSize, stickerImages]);

  drawingOptionsRef.current = { color: drawingColor, width: drawingSize, style: brushStyle, index };

  useEffect(() => {
    const host = drawingHost.current as unknown as HTMLElement | null;
    if (!visible || activeTool !== "draw" || !isImage || Platform.OS !== "web" || !host) return;
    const bounds = host.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const pixelRatio = window.devicePixelRatio || 1;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bounds.width * pixelRatio));
    canvas.height = Math.max(1, Math.round(bounds.height * pixelRatio));
    canvas.style.position = "absolute";
    canvas.style.inset = "0";
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.touchAction = "none";
    canvas.style.cursor = "crosshair";
    host.replaceChildren(canvas);
    const context = canvas.getContext("2d");
    if (!context) return () => host.replaceChildren();
    context.scale(pixelRatio, pixelRatio);
    let activeStroke: MediaStroke | null = null;
    const getPoint = (event: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      return {
        x: Math.min(1, Math.max(0, (event.clientX - rect.left) / Math.max(1, rect.width))),
        y: Math.min(1, Math.max(0, (event.clientY - rect.top) / Math.max(1, rect.height))),
      };
    };
    const down = (event: PointerEvent) => {
      event.preventDefault();
      try { canvas.setPointerCapture(event.pointerId); } catch { /* ignore unsupported capture */ }
      const options = drawingOptionsRef.current;
      const point = getPoint(event);
      activeStroke = { color: options.color, width: options.width, style: options.style, points: [point] };
      context.save();
      context.beginPath();
      context.moveTo(point.x * bounds.width, point.y * bounds.height);
      context.lineWidth = Math.max(1, bounds.width * options.width);
      context.lineCap = "round";
      context.lineJoin = "round";
      context.strokeStyle = options.style === "blur" ? "rgba(210,222,238,0.55)" : options.color;
      if (options.style === "thick") context.globalAlpha = 0.82;
    };
    const move = (event: PointerEvent) => {
      if (!activeStroke) return;
      event.preventDefault();
      const point = getPoint(event);
      activeStroke.points.push(point);
      context.lineTo(point.x * bounds.width, point.y * bounds.height);
      context.stroke();
    };
    const finish = () => {
      if (!activeStroke) return;
      context.restore();
      const stroke = activeStroke;
      activeStroke = null;
      if (stroke.points.length === 1) {
        const p = stroke.points[0];
        stroke.points.push({ x: Math.min(1, p.x + 0.002), y: Math.min(1, p.y + 0.002) });
      }
      const targetIndex = drawingOptionsRef.current.index;
      setEdits(previous => {
        setEditHistory(history => [
          ...history.slice(-19),
          previous.map(item => ({
            ...item,
            crop: { ...item.crop },
            strokes: [...item.strokes],
            stickers: [...(item.stickers || [])],
          })),
        ]);
        return previous.map((edit, itemIndex) => itemIndex === targetIndex
          ? { ...edit, strokes: [...edit.strokes, stroke] }
          : edit);
      });
      requestAnimationFrame(() => {
        context.clearRect(0, 0, bounds.width, bounds.height);
      });
    };
    canvas.addEventListener("pointerdown", down);
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerup", finish);
    canvas.addEventListener("pointercancel", finish);
    return () => {
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", finish);
      canvas.removeEventListener("pointercancel", finish);
      host.replaceChildren();
    };
  }, [visible, activeTool, isImage, stageSize]);

  const pushEditHistory = () => {
    setEditHistory(previous => [
      ...previous.slice(-19),
      edits.map(item => ({
        ...item,
        crop: { ...item.crop },
        strokes: [...item.strokes],
        stickers: [...(item.stickers || [])],
      })),
    ]);
  };

  const undoLastEdit = () => {
    if (!editHistory.length) return;
    const previousSnapshot = editHistory[editHistory.length - 1];
    setEditHistory(history => history.slice(0, -1));
    setEdits(previousSnapshot);
    setSelectedStickerKey(null);
  };

  const updateEdit = (patch: Partial<MediaEdit>) => {
    setEdits(previous => previous.map((edit, itemIndex) => itemIndex === index ? { ...edit, ...patch } : edit));
  };

  const targetCropAspect = () => {
    if (currentEdit.ratio === "free") return undefined;
    if (currentEdit.ratio === "original") return sourceAspect;
    return currentEdit.ratio === "square" ? 1 : currentEdit.ratio === "portrait" ? 4 / 5 : 16 / 9;
  };

  cropGesture.current = {
    ...cropGesture.current,
    index,
    crop: currentEdit.crop,
    sourceAspect,
    targetAspect: targetCropAspect(),
    size: stageSize,
  };
  textDrag.current = { x: currentEdit.overlayX, y: currentEdit.overlayY, index, size: stageSize };
  textGesture.current = {
    active: !!currentEdit.overlayText.trim() && activeTool !== "crop" && activeTool !== "draw",
    x: currentEdit.overlayX,
    y: currentEdit.overlayY,
    index,
    size: stageSize,
  };

  const cropHandleResponders = useMemo(() => Object.fromEntries(cropHandles.map(handle => [handle, PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: event => (event.nativeEvent.touches?.length || 0) >= 2,
    onPanResponderGrant: () => {
      cropDrag.current = { start: { ...cropGesture.current.crop }, index: cropGesture.current.index };
    },
    onPanResponderMove: (_event, gesture) => {
      const state = cropGesture.current;
      const next = resizeCropRect(
        cropDrag.current.start,
        handle,
        gesture.dx / Math.max(1, state.size.width),
        gesture.dy / Math.max(1, state.size.height),
        state.sourceAspect,
        state.targetAspect,
      );
      setEdits(previous => previous.map((edit, itemIndex) => itemIndex === cropDrag.current.index
        ? { ...edit, crop: next }
        : edit));
    },
  })])), []);

  const getPinchMetrics = (event: any) => {
    const touches = Array.from(event?.nativeEvent?.touches || []).slice(0, 2) as Array<{
      pageX?: number; pageY?: number; locationX?: number; locationY?: number;
    }>;
    if (touches.length < 2) return null;
    const host = stageHost.current as unknown as HTMLElement | null;
    const bounds = Platform.OS === "web" ? host?.getBoundingClientRect() : null;
    const scrollX = Platform.OS === "web" ? window.scrollX : 0;
    const scrollY = Platform.OS === "web" ? window.scrollY : 0;
    const point = (touch: typeof touches[number]) => ({
      x: bounds && touch.pageX !== undefined ? touch.pageX - bounds.left - scrollX : touch.locationX || 0,
      y: bounds && touch.pageY !== undefined ? touch.pageY - bounds.top - scrollY : touch.locationY || 0,
    });
    const first = point(touches[0]);
    const second = point(touches[1]);
    const width = Math.max(1, cropGesture.current.size.width);
    const height = Math.max(1, cropGesture.current.size.height);
    return {
      distance: Math.max(1, Math.hypot(second.x - first.x, second.y - first.y)),
      focusX: Math.max(0, Math.min(1, (first.x + second.x) / 2 / width)),
      focusY: Math.max(0, Math.min(1, (first.y + second.y) / 2 / height)),
    };
  };

  const pinchCropResponder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponderCapture: event =>
      activeTool === "crop" && (event.nativeEvent.touches?.length || 0) >= 2,
    onMoveShouldSetPanResponderCapture: event =>
      activeTool === "crop" && (event.nativeEvent.touches?.length || 0) >= 2,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: event => {
      const metrics = getPinchMetrics(event);
      if (!metrics) return;
      const crop = cropGesture.current;
      pinchCrop.current = {
        active: true,
        distance: metrics.distance,
        crop: { ...crop.crop },
        index: crop.index,
        focusX: metrics.focusX,
        focusY: metrics.focusY,
      };
    },
    onPanResponderMove: event => {
      const origin = pinchCrop.current;
      const metrics = getPinchMetrics(event);
      if (!origin.active || !metrics) return;
      const cropState = cropGesture.current;
      const next = zoomCropRect(
        origin.crop,
        metrics.distance / origin.distance,
        cropState.sourceAspect,
        cropState.targetAspect,
        origin.focusX,
        origin.focusY,
      );
      setEdits(previous => previous.map((edit, itemIndex) => itemIndex === origin.index
        ? { ...edit, crop: next }
        : edit));
    },
    onPanResponderRelease: () => { pinchCrop.current.active = false; },
    onPanResponderTerminate: () => { pinchCrop.current.active = false; },
  }), [activeTool]);

  const moveCropResponder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: event => (event.nativeEvent.touches?.length || 0) >= 2,
    onPanResponderGrant: () => {
      cropDrag.current = { start: { ...cropGesture.current.crop }, index: cropGesture.current.index };
    },
    onPanResponderMove: (_event, gesture) => {
      const state = cropGesture.current;
      const next = moveCropRect(
        cropDrag.current.start,
        gesture.dx / Math.max(1, state.size.width),
        gesture.dy / Math.max(1, state.size.height),
      );
      setEdits(previous => previous.map((edit, itemIndex) => itemIndex === cropDrag.current.index
        ? { ...edit, crop: next }
        : edit));
    },
  }), []);

  const textPanResponder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => textGesture.current.active,
    onMoveShouldSetPanResponder: () => textGesture.current.active,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => {
      textDrag.current = {
        x: textGesture.current.x,
        y: textGesture.current.y,
        index: textGesture.current.index,
        size: textGesture.current.size,
      };
    },
    onPanResponderMove: (_event, gesture) => {
      const origin = textDrag.current;
      const x = Math.max(.08, Math.min(.92, origin.x + gesture.dx / Math.max(1, origin.size.width)));
      const y = Math.max(.08, Math.min(.92, origin.y + gesture.dy / Math.max(1, origin.size.height)));
      setEdits(previous => previous.map((edit, itemIndex) => itemIndex === origin.index
        ? { ...edit, overlayX: x, overlayY: y }
        : edit));
    },
  }), []);

  const enterCrop = () => {
    setCropSnapshot({
      crop: { ...currentEdit.crop },
      ratio: currentEdit.ratio,
      rotation: currentEdit.rotation,
      mirrored: currentEdit.mirrored,
    });
    setActiveTool("crop");
  };
  const cancelCrop = () => {
    if (cropSnapshot) updateEdit(cropSnapshot);
    setCropSnapshot(null);
    setActiveTool("view");
  };
  const finishCrop = () => {
    setCropSnapshot(null);
    setActiveTool("view");
  };
  const resetCrop = () => updateEdit({
    crop: { ...FULL_CROP },
    ratio: "free",
    rotation: 0,
    mirrored: false,
  });
  const chooseRatio = (ratio: CropRatio) => {
    updateEdit({
      ratio,
      crop: ratio === "free" ? currentEdit.crop : cropForRatio(sourceAspect, ratio),
    });
  };
  const rotateImage = () => {
    updateEdit({
      rotation: (currentEdit.rotation + 90) % 360,
      ratio: "original",
      crop: { ...FULL_CROP },
    });
  };
  const changeFile = (nextIndex: number) => {
    setIndex(nextIndex);
    setImageAspect(1.2);
    setActiveTool("view");
    setCropSnapshot(null);
    setError("");
    setVideoPreviewError("");
    setQualityNotice("");
  };

  const downloadCurrentFile = async () => {
    if (!currentFile || Platform.OS !== "web" || typeof document === "undefined") {
      setQualityNotice("Le téléchargement est disponible depuis le navigateur.");
      return;
    }
    setDownloading(true);
    setError("");
    setQualityNotice("Préparation du téléchargement…");
    try {
      let output = currentFile;
      if (isImage) {
        output = await makeEditedImage(currentFile, currentEdit, hdQuality, {
          image: previewImage,
          stickerImages,
        });
      } else if (isVideo && videoNeedsProcessing(currentEdit, hdQuality)) {
        output = await makeEditedVideo(currentFile, currentEdit, hdQuality);
      }
      const url = URL.createObjectURL(output);
      const link = document.createElement("a");
      link.href = url;
      link.download = output.name || `media-${index + 1}`;
      link.rel = "noopener";
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
      setQualityNotice("Téléchargement démarré.");
    } catch (e: any) {
      const detail = typeof e?.detail === "string" ? e.detail.trim() : "";
      const message = typeof e?.message === "string" ? e.message.trim() : "";
      setError(detail || message || "Impossible de télécharger le média.");
      setQualityNotice("");
    } finally {
      setDownloading(false);
    }
  };

  const addFiles = () => {
    if (!allowAdditionalFiles || Platform.OS !== "web" || typeof document === "undefined" || sending || downloading) return;
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*,video/*,application/pdf,audio/*";
    input.multiple = true;
    input.onchange = () => {
      const selected = Array.from(input.files || []).map(normalizeMediaFile);
      if (!selected.length) return;
      const nextFiles = [...composerFiles, ...selected];
      try {
        validateChatFiles(nextFiles);
        setComposerFiles(nextFiles);
        setEdits(previous => [...previous, ...selected.map(() => blankEdit())]);
        if (!nextFiles.every(file => file.type.startsWith("image/") || file.type.startsWith("audio/"))) setViewOnce(false);
        setIndex(composerFiles.length);
        setActiveTool("view");
        setError("");
      } catch (e: any) {
        setError(typeof e?.message === "string" ? e.message : "Ces fichiers ne peuvent pas être ajoutés.");
      }
    };
    input.click();
  };

  const removeFile = (removeIndex: number) => {
    if (sending || downloading) return;
    if (composerFiles.length <= 1) {
      onClose();
      return;
    }
    const nextFiles = composerFiles.filter((_, itemIndex) => itemIndex !== removeIndex);
    setComposerFiles(nextFiles);
    setEdits(previous => previous.filter((_, itemIndex) => itemIndex !== removeIndex));
    setIndex(current => current > removeIndex
      ? current - 1
      : current === removeIndex ? Math.min(removeIndex, nextFiles.length - 1) : current);
    setActiveTool("view");
    setError("");
  };

  const addEmojiSticker = (emoji: string) => {
    pushEditHistory();
    const key = `emoji-${Date.now()}-${currentEdit.stickers.length}`;
    const sticker = {
      key,
      emoji,
      x: 0.5,
      y: 0.48,
      size: 0.2,
    };
    updateEdit({ stickers: [...currentEdit.stickers, sticker] });
    setSelectedStickerKey(key);
    setActiveTool("view");
    setError("");
  };

  const removeSticker = (key: string) => {
    pushEditHistory();
    updateEdit({ stickers: currentEdit.stickers.filter(item => item.key !== key) });
    setSelectedStickerKey(current => current === key ? null : current);
  };

  const addSticker = async (file: Attachment) => {
    try {
      const url = await protectedFileUrl(file.id, { cache: false });
      if (url.startsWith("blob:")) stickerObjectUrls.current.add(url);
      pushEditHistory();
      const key = `${file.id}-${Date.now()}-${currentEdit.stickers.length}`;
      const offset = currentEdit.stickers.length % 4;
      const sticker = {
        key,
        url,
        x: 0.5 + (offset % 2 ? 0.1 : -0.06),
        y: 0.48 + Math.floor(offset / 2) * 0.1,
        size: 0.24,
      };
      updateEdit({ stickers: [...currentEdit.stickers, sticker] });
      setSelectedStickerKey(key);
      setActiveTool("view");
      setError("");
    } catch (e: any) {
      setError(typeof e?.message === "string" ? e.message : "Impossible de charger ce sticker.");
    }
  };

  const toggleHdQuality = () => {
    const next = !hdQuality;
    setHdQuality(next);
    setQualityNotice(isVideo
      ? next
        ? "Recadrage vidéo en HD."
        : "Qualité standard."
      : next
        ? "HD activé : haute résolution."
        : "HD désactivé : envoi rapide.");
  };

  const confirm = async () => {
    if (!composerFiles.length || sending || downloading) return;
    setSending(true);
    setError("");
    try {
      const edited = await Promise.all(composerFiles.map(async (file, itemIndex) => {
        const edit = edits[itemIndex] || blankEdit();
        if (file.type.startsWith("image/")) {
          return makeEditedImage(
            file,
            edit,
            hdQuality,
            itemIndex === index ? { image: previewImage, stickerImages } : undefined,
          );
        }
        if (file.type.startsWith("video/") && videoNeedsProcessing(edit, hdQuality)) {
          return makeEditedVideo(file, edit, hdQuality, videoOutputLimitBytes);
        }
        return file;
      }));
      await onConfirm(edited, caption.trim(), canUseViewOnce ? viewOnce : false);
    } catch (e: any) {
      const detail = typeof e?.detail === "string" ? e.detail.trim() : "";
      const message = typeof e?.message === "string" ? e.message.trim() : "";
      setError(detail || message || "Préparation des médias impossible.");
      setSending(false);
    }
  };

  const ratioBox = currentEdit.crop;
  const cropLeft = ratioBox.x * stageSize.width;
  const cropTop = ratioBox.y * stageSize.height;
  const cropWidth = ratioBox.width * stageSize.width;
  const cropHeight = ratioBox.height * stageSize.height;
  const handlePosition: Record<Exclude<CropHandle, "move">, [number, number]> = {
    nw: [cropLeft, cropTop],
    n: [cropLeft + cropWidth / 2, cropTop],
    ne: [cropLeft + cropWidth, cropTop],
    e: [cropLeft + cropWidth, cropTop + cropHeight / 2],
    se: [cropLeft + cropWidth, cropTop + cropHeight],
    s: [cropLeft + cropWidth / 2, cropTop + cropHeight],
    sw: [cropLeft, cropTop + cropHeight],
    w: [cropLeft, cropTop + cropHeight / 2],
  };
  const overlayTargetWidth = Math.max(70, stageSize.width * .88);
  const overlayTargetHeight = Math.max(38, stageSize.height * currentEdit.overlaySize * 2.8);
  const overlayAnchorOffset = currentEdit.overlayAlign === "left"
    ? 0
    : currentEdit.overlayAlign === "right" ? overlayTargetWidth : overlayTargetWidth / 2;
  const overlayTargetLeft = Math.max(0, Math.min(
    stageSize.width - overlayTargetWidth,
    currentEdit.overlayX * stageSize.width - overlayAnchorOffset,
  ));
  const overlayTargetTop = Math.max(0, Math.min(
    stageSize.height - overlayTargetHeight,
    currentEdit.overlayY * stageSize.height - overlayTargetHeight / 2,
  ));

  const cropOverlay = activeTool === "crop" && <View pointerEvents="box-none" style={StyleSheet.absoluteFill} testID="messenger-media-crop-overlay">
    <View pointerEvents="none" style={[styles.cropShade, { left: 0, top: 0, right: 0, height: cropTop }]} />
    <View pointerEvents="none" style={[styles.cropShade, { left: 0, top: cropTop + cropHeight, right: 0, bottom: 0 }]} />
    <View pointerEvents="none" style={[styles.cropShade, { left: 0, top: cropTop, width: cropLeft, height: cropHeight }]} />
    <View pointerEvents="none" style={[styles.cropShade, { left: cropLeft + cropWidth, top: cropTop, right: 0, height: cropHeight }]} />
    <View
      {...moveCropResponder.panHandlers}
      style={[styles.cropBox, { left: cropLeft, top: cropTop, width: cropWidth, height: cropHeight }]}
      accessibilityRole="adjustable"
      accessibilityLabel="Déplacer le cadre de recadrage"
      testID="messenger-media-crop-frame"
    >
      <View pointerEvents="none" style={[styles.gridLineVertical, { left: "33.333%" }]} />
      <View pointerEvents="none" style={[styles.gridLineVertical, { left: "66.666%" }]} />
      <View pointerEvents="none" style={[styles.gridLineHorizontal, { top: "33.333%" }]} />
      <View pointerEvents="none" style={[styles.gridLineHorizontal, { top: "66.666%" }]} />
      <View pointerEvents="none" style={[styles.cropCorner, styles.cropCornerNW]} />
      <View pointerEvents="none" style={[styles.cropCorner, styles.cropCornerNE]} />
      <View pointerEvents="none" style={[styles.cropCorner, styles.cropCornerSW]} />
      <View pointerEvents="none" style={[styles.cropCorner, styles.cropCornerSE]} />
      <View pointerEvents="none" style={[styles.cropEdgeH, styles.cropEdgeN]} />
      <View pointerEvents="none" style={[styles.cropEdgeH, styles.cropEdgeS]} />
      <View pointerEvents="none" style={[styles.cropEdgeV, styles.cropEdgeW]} />
      <View pointerEvents="none" style={[styles.cropEdgeV, styles.cropEdgeE]} />
    </View>
    {cropHandles.map(handle => {
      const [centerX, centerY] = handlePosition[handle];
      const horizontal = handle === "e" || handle === "w";
      const vertical = handle === "n" || handle === "s";
      const handleWidth = horizontal ? 24 : vertical ? 40 : 32;
      const handleHeight = horizontal ? 40 : vertical ? 24 : 32;
      const left = Math.max(0, Math.min(stageSize.width - handleWidth, centerX - handleWidth / 2));
      const top = Math.max(0, Math.min(stageSize.height - handleHeight, centerY - handleHeight / 2));
      return <View
        key={handle}
        {...cropHandleResponders[handle].panHandlers}
        style={[styles.cropHandle, { left, top, width: handleWidth, height: handleHeight }]}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={handleLabels[handle]}
        testID={`messenger-media-crop-handle-${handle}`}
      />;
    })}
  </View>;

  const pickSpectrumColor = (event: any) => {
    const host = spectrumHost.current as unknown as HTMLElement | null;
    let ratio = spectrumRatio;
    if (Platform.OS === "web" && host) {
      const rect = host.getBoundingClientRect();
      const touch = event?.nativeEvent?.touches?.[0] || event?.nativeEvent;
      const clientY = touch?.pageY !== undefined ? touch.pageY - window.scrollY : touch?.clientY;
      if (typeof clientY === "number" && rect.height > 0) {
        ratio = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
      }
    } else if (typeof event?.nativeEvent?.locationY === "number") {
      ratio = Math.max(0, Math.min(1, event.nativeEvent.locationY / 220));
    }
    setSpectrumRatio(ratio);
    updateEdit({ overlayColor: colorFromSpectrum(ratio) });
  };

  const spectrumResponder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: event => pickSpectrumColor(event),
    onPanResponderMove: event => pickSpectrumColor(event),
  }), [index]);

  const cycleTextAlign = () => {
    const next = currentEdit.overlayAlign === "center"
      ? "left"
      : currentEdit.overlayAlign === "left" ? "right" : "center";
    updateEdit({ overlayAlign: next });
  };

  const activeFontSpec = overlayFontSpec(currentEdit.overlayStyle);

  const textEditorOverlay = activeTool === "text" && isImage && (
    <View style={styles.textOverlayRoot} testID="messenger-media-text-editor">
      <View style={styles.textOverlayTopBar}>
        <TouchableOpacity
          onPress={() => setActiveTool("view")}
          style={styles.textDonePill}
          accessibilityRole="button"
          accessibilityLabel="Terminer l’édition du texte"
          testID="messenger-media-text-done"
        >
          <Text style={styles.textDonePillLabel}>Terminé</Text>
        </TouchableOpacity>
        <View style={styles.textTopCenterActions}>
          <TouchableOpacity
            onPress={cycleTextAlign}
            style={styles.textCircleAction}
            accessibilityRole="button"
            accessibilityLabel={`Alignement du texte : ${currentEdit.overlayAlign}`}
            testID="messenger-media-text-align"
          >
            <View style={[
              styles.alignIconWrap,
              currentEdit.overlayAlign === "left" && styles.alignIconLeft,
              currentEdit.overlayAlign === "right" && styles.alignIconRight,
            ]}>
              <View style={[styles.alignBar, { width: 16 }]} />
              <View style={[styles.alignBar, { width: 11 }]} />
              <View style={[styles.alignBar, { width: 16 }]} />
              <View style={[styles.alignBar, { width: 9 }]} />
            </View>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => updateEdit({ overlayBackground: !currentEdit.overlayBackground })}
            style={[styles.textCircleAction, currentEdit.overlayBackground && styles.textCircleActionActive]}
            accessibilityRole="button"
            accessibilityLabel={currentEdit.overlayBackground ? "Retirer le fond du texte" : "Ajouter un fond au texte"}
            accessibilityState={{ checked: currentEdit.overlayBackground }}
            testID="messenger-media-text-background"
          >
            <View style={[styles.textBgGlyphBox, currentEdit.overlayBackground && styles.textBgGlyphBoxActive]}>
              <Text style={[styles.textBgGlyph, currentEdit.overlayBackground && styles.textBgGlyphActive]}>A</Text>
            </View>
          </TouchableOpacity>
        </View>
        <View style={styles.textTopSpacer} />
      </View>

      <View style={styles.textOverlayCenter}>
        <TextInput
          value={currentEdit.overlayText}
          onChangeText={overlayText => updateEdit({ overlayText })}
          placeholder="Ajouter du texte"
          placeholderTextColor="rgba(255,255,255,.66)"
          multiline
          autoFocus
          maxLength={160}
          style={[
            styles.textInlineInput,
            currentEdit.overlayBackground && styles.textInlineInputBg,
            {
              color: currentEdit.overlayColor,
              textAlign: currentEdit.overlayAlign === "left" || currentEdit.overlayAlign === "right"
                ? currentEdit.overlayAlign
                : "center",
              fontFamily: activeFontSpec.family,
              fontWeight: activeFontSpec.weight,
              fontStyle: activeFontSpec.italic ? "italic" : "normal",
            },
          ]}
          testID="messenger-media-overlay-text"
        />
      </View>

      <View
        ref={spectrumHost}
        {...spectrumResponder.panHandlers}
        style={styles.spectrumTouchArea}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel="Couleur du texte"
        testID="messenger-media-text-color-slider"
      >
        <View pointerEvents="none" style={styles.spectrumTrack}>
          {TEXT_SPECTRUM_COLORS.map((swatch, swatchIndex) => (
            <View key={`${swatch}-${swatchIndex}`} style={[styles.spectrumStop, { backgroundColor: swatch }]} />
          ))}
        </View>
        <View
          pointerEvents="none"
          style={[
            styles.spectrumThumb,
            { top: Math.max(0, Math.min(204, spectrumRatio * 204)), backgroundColor: currentEdit.overlayColor },
          ]}
        />
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="always"
        style={styles.fontStripScroll}
        contentContainerStyle={styles.fontStrip}
        accessibilityLabel="Styles de police"
        testID="messenger-media-text-styles"
      >
        {TEXT_STYLES.map(item => {
          const selected = currentEdit.overlayStyle === item.value;
          return (
            <TouchableOpacity
              key={item.value}
              onPress={() => updateEdit({ overlayStyle: item.value })}
              style={[styles.fontPill, selected && styles.fontPillSelected]}
              accessibilityRole="button"
              accessibilityLabel={`Style ${item.label}`}
              accessibilityState={{ selected }}
              testID={`messenger-media-text-style-${item.value}`}
            >
              <Text
                style={[
                  styles.fontPillText,
                  selected && styles.fontPillTextSelected,
                  {
                    fontFamily: item.family,
                    fontWeight: item.weight,
                    fontStyle: item.italic ? "italic" : "normal",
                  },
                ]}
              >
                Aa
              </Text>
            </TouchableOpacity>
          );
        })}
      </ScrollView>
    </View>
  );

  const pickDrawSpectrumColor = (event: any) => {
    const host = drawSpectrumHost.current as unknown as HTMLElement | null;
    let ratio = drawSpectrumRatio;
    if (Platform.OS === "web" && host) {
      const rect = host.getBoundingClientRect();
      const touch = event?.nativeEvent?.touches?.[0] || event?.nativeEvent;
      const clientY = touch?.pageY !== undefined ? touch.pageY - window.scrollY : touch?.clientY;
      if (typeof clientY === "number" && rect.height > 0) {
        ratio = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
      }
    } else if (typeof event?.nativeEvent?.locationY === "number") {
      ratio = Math.max(0, Math.min(1, event.nativeEvent.locationY / 220));
    }
    setDrawSpectrumRatio(ratio);
    setDrawingColor(colorFromSpectrum(ratio));
  };

  const drawSpectrumResponder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: event => pickDrawSpectrumColor(event),
    onPanResponderMove: event => pickDrawSpectrumColor(event),
  }), []);

  const selectBrush = (style: BrushStyle) => {
    const found = BRUSH_STYLES.find(item => item.value === style) || BRUSH_STYLES[1];
    setBrushStyle(found.value);
    setDrawingSize(found.width);
  };

  const drawEditorOverlay = activeTool === "draw" && isImage && (
    <View pointerEvents="box-none" style={styles.drawOverlayRoot} testID="messenger-media-draw-editor">
      <View pointerEvents="box-none" style={styles.textOverlayTopBar}>
        <TouchableOpacity
          onPress={() => setActiveTool("view")}
          style={styles.textDonePill}
          accessibilityRole="button"
          accessibilityLabel="Terminer le dessin"
          testID="messenger-media-draw-done"
        >
          <Text style={styles.textDonePillLabel}>Terminé</Text>
        </TouchableOpacity>
        <View style={styles.textTopCenterActions}>
          {currentEdit.strokes.length > 0 && (
            <TouchableOpacity
              onPress={() => updateEdit({ strokes: currentEdit.strokes.slice(0, -1) })}
              style={styles.textCircleAction}
              accessibilityRole="button"
              accessibilityLabel="Annuler le dernier trait"
              testID="messenger-media-draw-undo"
            >
              <Ionicons name="arrow-undo-outline" size={20} color="#fff" />
            </TouchableOpacity>
          )}
        </View>
        <View style={styles.drawActivePencilBadge}>
          <Ionicons name="pencil" size={20} color="#fff" />
        </View>
      </View>

      <View
        ref={drawSpectrumHost}
        {...drawSpectrumResponder.panHandlers}
        style={styles.spectrumTouchArea}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel="Couleur du crayon"
        testID="messenger-media-draw-color-slider"
      >
        <View pointerEvents="none" style={styles.spectrumTrack}>
          {TEXT_SPECTRUM_COLORS.map((swatch, swatchIndex) => (
            <View key={`draw-${swatch}-${swatchIndex}`} style={[styles.spectrumStop, { backgroundColor: swatch }]} />
          ))}
        </View>
        <View
          pointerEvents="none"
          style={[
            styles.spectrumThumb,
            { top: Math.max(0, Math.min(204, drawSpectrumRatio * 204)), backgroundColor: drawingColor },
          ]}
        />
      </View>

      <View pointerEvents="box-none" style={styles.drawBrushBar} testID="messenger-media-draw-styles">
        {BRUSH_STYLES.map(item => {
          const selected = brushStyle === item.value;
          return (
            <TouchableOpacity
              key={item.value}
              onPress={() => selectBrush(item.value)}
              style={[styles.drawBrushButton, selected && styles.drawBrushButtonSelected]}
              accessibilityRole="button"
              accessibilityLabel={`Pinceau ${item.label}`}
              accessibilityState={{ selected }}
              testID={`messenger-media-draw-style-${item.value}`}
            >
              {item.value === "blur" ? (
                <Ionicons name="grid-outline" size={22} color="#fff" />
              ) : (
                <View style={[
                  styles.brushStrokePreview,
                  item.value === "thin" && styles.brushStrokeThin,
                  item.value === "medium" && styles.brushStrokeMedium,
                  item.value === "thick" && styles.brushStrokeThick,
                ]} />
              )}
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );

  const stickerPickerOverlay = activeTool === "stickers" && isImage && (
    <View style={styles.stickerSheetRoot} testID="messenger-media-sticker-sheet">
      <View style={styles.stickerSheetHeader}>
        <TouchableOpacity
          onPress={() => setActiveTool("view")}
          style={styles.textCircleAction}
          accessibilityRole="button"
          accessibilityLabel="Fermer les stickers et emojis"
          testID="messenger-media-sticker-close"
        >
          <Ionicons name="arrow-back" size={21} color="#fff" />
        </TouchableOpacity>
        <View style={styles.stickerTabSwitch}>
          <TouchableOpacity
            onPress={() => setStickerTab("emoji")}
            style={[styles.stickerTabBtn, stickerTab === "emoji" && styles.stickerTabBtnActive]}
            accessibilityRole="tab"
            accessibilityLabel="Emojis"
            accessibilityState={{ selected: stickerTab === "emoji" }}
            testID="messenger-media-sticker-tab-emoji"
          >
            <Ionicons name="happy-outline" size={20} color={stickerTab === "emoji" ? "#fff" : "#8f9caf"} />
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => setStickerTab("stickers")}
            style={[styles.stickerTabBtn, stickerTab === "stickers" && styles.stickerTabBtnActive]}
            accessibilityRole="tab"
            accessibilityLabel="Stickers"
            accessibilityState={{ selected: stickerTab === "stickers" }}
            testID="messenger-media-sticker-tab-stickers"
          >
            <Ionicons name="albums-outline" size={20} color={stickerTab === "stickers" ? "#fff" : "#8f9caf"} />
          </TouchableOpacity>
        </View>
        <View style={styles.stickerHeaderSpacer} />
      </View>

      <View style={styles.stickerSheetBody}>
        {stickerTab === "emoji" ? (
          <EmojiKeyboard
            onEmojiSelected={item => addEmojiSticker(item.emoji)}
            enableRecentlyUsed
            storage={composerEmojiStorage}
            enableSearchBar
            categoryPosition="bottom"
            defaultHeight={Math.max(300, windowHeight - 110)}
            hideHeader
            disableSafeArea
            colorScheme="dark"
            translation={composerEmojiTranslation}
            theme={composerEmojiTheme}
          />
        ) : (
          <StickerPickerPanel
            stickers={stickerFiles}
            savedStickers={[]}
            packStickers={[]}
            builtinStickers={[]}
            darkMode
            showCreate={false}
            onSelect={addSticker}
          />
        )}
      </View>
    </View>
  );

  const isCropMode = activeTool === "crop";
  const showTopChrome = activeTool !== "text" && activeTool !== "draw" && activeTool !== "stickers";

  return (
    <Modal visible={visible} transparent animationType="none" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet} testID="messenger-media-composer">
          {showTopChrome && <View style={styles.header}>
            <TouchableOpacity
              onPress={onClose}
              disabled={sending || downloading}
              accessibilityRole="button"
              accessibilityLabel="Annuler la sélection"
              testID="messenger-media-cancel"
              style={styles.headerSide}
            >
              <Ionicons name="close" size={24} color="#fff" />
            </TouchableOpacity>
            <View style={styles.headerTools}>
              {editHistory.length > 0 && <TouchableOpacity
                onPress={undoLastEdit}
                disabled={sending || downloading}
                style={styles.toolbarButton}
                accessibilityRole="button"
                accessibilityLabel="Annuler la dernière modification"
                testID="messenger-media-undo"
              >
                <Ionicons name="arrow-undo-outline" size={20} color="#fff" />
              </TouchableOpacity>}
              <TouchableOpacity
                onPress={downloadCurrentFile}
                disabled={!currentFile || sending || downloading}
                style={styles.toolbarButton}
                accessibilityRole="button"
                accessibilityLabel="Enregistrer le média sur l’appareil"
                testID="messenger-media-download"
              >
                {downloading
                  ? <ActivityIndicator color="#fff" size="small" />
                  : <Ionicons name="download-outline" size={21} color="#fff" />}
              </TouchableOpacity>
              {(isImage || isVideo) && <TouchableOpacity
                onPress={toggleHdQuality}
                disabled={sending || downloading}
                style={[styles.toolbarButton, hdQuality && styles.toolbarButtonSelected]}
                accessibilityRole="button"
                accessibilityLabel={isVideo
                  ? hdQuality ? "Activer la qualité HD de la vidéo" : "Envoyer la vidéo en définition standard"
                  : hdQuality ? "Désactiver la qualité HD" : "Activer la qualité HD"}
                accessibilityState={{ selected: hdQuality }}
                testID="messenger-media-hd"
              >
                <Text style={styles.hdText}>HD</Text>
              </TouchableOpacity>}
              <TouchableOpacity
                onPress={() => activeTool === "crop" ? cancelCrop() : enterCrop()}
                disabled={(!isImage && !isVideo) || sending || downloading}
                style={[styles.toolbarButton, activeTool === "crop" && styles.toolbarButtonSelected, !isImage && !isVideo && styles.toolbarButtonDisabled]}
                accessibilityRole="button"
                accessibilityLabel={isVideo ? "Recadrer la vidéo" : "Recadrer la photo"}
                testID="messenger-media-tool-crop"
              >
                <Ionicons name="crop-outline" size={20} color="#fff" />
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => { setStickerTab("emoji"); setActiveTool("stickers"); }}
                disabled={!isImage || sending || downloading}
                style={[styles.toolbarButton, !isImage && styles.toolbarButtonDisabled]}
                accessibilityRole="button"
                accessibilityLabel="Ajouter un sticker ou un emoji à la photo"
                testID="messenger-media-tool-stickers"
              >
                <Ionicons name="happy-outline" size={21} color="#fff" />
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => setActiveTool("text")}
                disabled={!isImage || sending || downloading}
                style={[styles.toolbarButton, !isImage && styles.toolbarButtonDisabled]}
                accessibilityRole="button"
                accessibilityLabel="Ajouter du texte à la photo"
                testID="messenger-media-tool-text"
              >
                <Text style={styles.aaText}>Aa</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => setActiveTool("draw")}
                disabled={!isImage || sending || downloading}
                style={[styles.toolbarButton, !isImage && styles.toolbarButtonDisabled]}
                accessibilityRole="button"
                accessibilityLabel="Dessiner sur la photo"
                testID="messenger-media-tool-draw"
              >
                <Ionicons name="brush-outline" size={21} color="#fff" />
              </TouchableOpacity>
            </View>
          </View>}
          {showTopChrome && qualityNotice ? (
            <View pointerEvents="none" style={!isCropMode ? styles.qualityNoticeFloating : undefined}>
              <Text style={styles.qualityNotice} testID="messenger-media-quality-notice">{qualityNotice}</Text>
            </View>
          ) : null}

          {currentFile && (
            <View
              style={isCropMode ? styles.stageAreaCrop : styles.stageArea}
              onLayout={event => {
                const { width, height } = event.nativeEvent.layout;
                const innerHeight = Math.max(1, height - 8);
                if (width > 1 && innerHeight > 1) {
                  setStageBounds({ width, height: innerHeight });
                }
              }}
            >
              {isImage ? (
                <View
                  ref={stageHost}
                  {...pinchCropResponder.panHandlers}
                  style={[styles.imageStage, { width: stageWidth, height: stageHeight }]}
                  onLayout={event => {
                    const { width, height } = event.nativeEvent.layout;
                    if (width > 1 && height > 1) setStageSize({ width, height });
                  }}
                  testID="messenger-media-image-stage"
                >
                  {Platform.OS === "web" ? (
                    <>
                      {!previewImage && fileObjectUrl ? (
                        <Image
                          source={{ uri: fileObjectUrl }}
                          resizeMode="contain"
                          style={StyleSheet.absoluteFillObject}
                        />
                      ) : null}
                      <View ref={previewHost} pointerEvents="none" style={styles.canvasLayer} />
                    </>
                  ) : fileObjectUrl ? (
                    <Image
                      source={{ uri: fileObjectUrl }}
                      resizeMode="contain"
                      style={[StyleSheet.absoluteFillObject, {
                        transform: [{ rotate: `${currentEdit.rotation}deg` }, { scaleX: currentEdit.mirrored ? -1 : 1 }],
                      }]}
                    />
                  ) : <ActivityIndicator color="#fff" />}

                  {cropOverlay}

                  {activeTool !== "crop" && activeTool !== "draw" && !!currentEdit.overlayText.trim() && <View
                    {...textPanResponder.panHandlers}
                    style={[
                      styles.textDragTarget,
                      activeTool === "text" ? styles.textDragActive : styles.textDragIdle,
                      { left: overlayTargetLeft, top: overlayTargetTop, width: overlayTargetWidth, height: overlayTargetHeight },
                    ]}
                    accessible
                    accessibilityRole="adjustable"
                    accessibilityLabel="Déplacer le texte sur la photo"
                    testID="messenger-media-text-overlay"
                  />}

                  {activeTool === "view" && (currentEdit.stickers || []).map((sticker, stickerIndex) => {
                    const boxSize = Math.max(44, Math.min(stageSize.width, stageSize.height) * sticker.size);
                    const left = Math.max(0, Math.min(stageSize.width - boxSize, sticker.x * stageSize.width - boxSize / 2));
                    const top = Math.max(0, Math.min(stageSize.height - boxSize, sticker.y * stageSize.height - boxSize / 2));
                    const isSelected = selectedStickerKey === sticker.key;
                    return (
                      <View
                        key={sticker.key}
                        onStartShouldSetResponder={() => true}
                        onMoveShouldSetResponder={() => true}
                        onResponderGrant={event => {
                          const touch = event.nativeEvent;
                          stickerDrag.current = {
                            key: sticker.key,
                            startX: sticker.x,
                            startY: sticker.y,
                            clientX: touch.pageX,
                            clientY: touch.pageY,
                            moved: false,
                          };
                          setSelectedStickerKey(sticker.key);
                        }}
                        onResponderMove={event => {
                          const drag = stickerDrag.current;
                          if (!drag || drag.key !== sticker.key) return;
                          const dx = event.nativeEvent.pageX - drag.clientX;
                          const dy = event.nativeEvent.pageY - drag.clientY;
                          if (Math.hypot(dx, dy) > 3) drag.moved = true;
                          const nextX = Math.max(0.06, Math.min(0.94, drag.startX + dx / Math.max(1, stageSize.width)));
                          const nextY = Math.max(0.06, Math.min(0.94, drag.startY + dy / Math.max(1, stageSize.height)));
                          setEdits(previous => previous.map((edit, itemIndex) => itemIndex === index
                            ? {
                              ...edit,
                              stickers: edit.stickers.map(item => item.key === sticker.key
                                ? { ...item, x: nextX, y: nextY }
                                : item),
                            }
                            : edit));
                        }}
                        onResponderRelease={() => { stickerDrag.current = null; }}
                        style={[
                          styles.stickerDragTarget,
                          isSelected && styles.stickerDragSelected,
                          { left, top, width: boxSize, height: boxSize },
                        ]}
                        accessible
                        accessibilityRole="adjustable"
                        accessibilityLabel="Déplacer le sticker sur la photo"
                        testID={`messenger-media-sticker-overlay-${stickerIndex}`}
                      >
                        {isSelected && (
                          <TouchableOpacity
                            onPress={() => removeSticker(sticker.key)}
                            style={styles.stickerDeleteBadge}
                            accessibilityRole="button"
                            accessibilityLabel="Supprimer ce sticker"
                            testID={`messenger-media-sticker-remove-${stickerIndex}`}
                          >
                            <Ionicons name="close" size={13} color="#fff" />
                          </TouchableOpacity>
                        )}
                      </View>
                    );
                  })}

                  <View
                    ref={drawingHost}
                    pointerEvents={activeTool === "draw" ? "auto" : "none"}
                    style={[styles.drawingLayer, activeTool === "crop" && styles.hidden]}
                    testID="messenger-media-drawing-layer"
                  />
                </View>
              ) : isVideo ? (
                <View
                  ref={stageHost}
                  {...pinchCropResponder.panHandlers}
                  style={[styles.imageStage, { width: stageWidth, height: stageHeight }]}
                  onLayout={event => setStageSize({
                    width: Math.max(1, event.nativeEvent.layout.width),
                    height: Math.max(1, event.nativeEvent.layout.height),
                  })}
                  testID="messenger-media-video-stage"
                >
                  <View ref={videoHost} pointerEvents={activeTool === "crop" ? "none" : "auto"} style={styles.videoStage}>
                    {!fileObjectUrl && <ActivityIndicator color="#fff" />}
                  </View>
                  {cropOverlay}
                </View>
              ) : (
                <View style={styles.filePreview}>
                  <Ionicons name="document-text-outline" size={54} color="#d5e1f3" />
                  <Text style={styles.fileName} numberOfLines={2}>{currentFile.name}</Text>
                  <Text style={styles.fileSize}>{Math.max(1, Math.round(currentFile.size / 1024))} Ko · sera envoyé avec les médias</Text>
                </View>
              )}
              {activeTool === "view" && <View style={styles.mediaStripOverlay}>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.mediaStrip}
                  accessibilityLabel="Médias sélectionnés"
                  testID="messenger-media-strip"
                >
                  {composerFiles.map((file, itemIndex) => (
                    <View key={`${file.name}-${itemIndex}`} style={styles.mediaThumbWrap}>
                      <TouchableOpacity
                        onPress={() => changeFile(itemIndex)}
                        style={[styles.mediaThumb, itemIndex === index && styles.mediaThumbSelected]}
                        accessibilityRole="button"
                        accessibilityLabel={`Ouvrir le média ${itemIndex + 1}`}
                        testID={`messenger-media-item-${itemIndex}`}
                      >
                        {isImageFile(file) && objectUrls[itemIndex]
                          ? <Image source={{ uri: objectUrls[itemIndex] }} resizeMode="cover" style={styles.mediaThumbImage} />
                          : <View style={styles.mediaThumbPlaceholder}>
                            <Ionicons name={file.type.startsWith("video/") ? "videocam-outline" : "document-outline"} size={21} color="#e1e8f3" />
                          </View>}
                      </TouchableOpacity>
                      <TouchableOpacity
                        onPress={() => removeFile(itemIndex)}
                        style={styles.mediaThumbRemove}
                        accessibilityRole="button"
                        accessibilityLabel={`Supprimer le média ${itemIndex + 1}`}
                        testID={`messenger-media-remove-${itemIndex}`}
                      >
                        <Ionicons name="close" size={13} color="#fff" />
                      </TouchableOpacity>
                    </View>
                  ))}
                  <TouchableOpacity
                    onPress={addFiles}
                    style={styles.addMediaTile}
                    accessibilityRole="button"
                    accessibilityLabel="Ajouter des photos ou vidéos"
                    testID="messenger-media-add"
                  >
                    <Ionicons name="add" size={23} color="#dce6f5" />
                  </TouchableOpacity>
                </ScrollView>
              </View>}
            </View>
          )}

          {activeTool === "crop" && <ScrollView
            style={[styles.editorScroll, styles.editorScrollCrop]}
            contentContainerStyle={styles.editorContent}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {(isImage || isVideo) && <MediaEditorControls
              tool={activeTool}
              currentEdit={currentEdit}
              drawingColor={drawingColor}
              drawingSize={drawingSize}
              allowTransformTools={isImage}
              onUpdate={updateEdit}
              onChooseRatio={chooseRatio}
              onRotate={rotateImage}
              onResetCrop={resetCrop}
              onCancelCrop={cancelCrop}
              onFinishCrop={finishCrop}
              onDrawingColor={setDrawingColor}
              onDrawingSize={setDrawingSize}
              onTextDone={() => setActiveTool("view")}
              onDrawDone={() => setActiveTool("view")}
            />}

          </ScrollView>}

          {activeTool === "view" && <View style={styles.bottomDock}>
            {isVideo && !!videoPreviewError && <Text
              style={styles.videoPreviewWarning}
              accessibilityRole="alert"
              testID="messenger-video-preview-warning"
            >
              {videoPreviewError}
            </Text>}
            {error ? <Text style={styles.error} accessibilityRole="alert" testID="messenger-media-error">{error}</Text> : null}
            <View style={[
              styles.footer,
              !allowAdditionalFiles && !showCaption && !canUseViewOnce && styles.footerStandalone,
            ]}>
              {(allowAdditionalFiles || showCaption || canUseViewOnce) && <View style={styles.footerInputBar}>
                {allowAdditionalFiles && <TouchableOpacity
                  onPress={addFiles}
                  disabled={sending || downloading}
                  style={styles.footerAdd}
                  accessibilityRole="button"
                  accessibilityLabel="Ajouter un autre média"
                  testID="messenger-media-add-footer"
                >
                  <Ionicons name="image-outline" size={22} color="#dce6f5" />
                  <Ionicons name="add-circle" size={12} color="#4d96ff" style={styles.addBadge} />
                </TouchableOpacity>}
                {showCaption && <TextInput
                  value={caption}
                  onChangeText={value => {
                    setCaption(value);
                    setCaptionHeight(captionHeightFor(value));
                  }}
                  placeholder="Ajouter une légende…"
                  placeholderTextColor="#8f9caf"
                  multiline
                  numberOfLines={1}
                  maxLength={1000}
                  style={[styles.caption, { height: captionHeight }]}
                  testID="messenger-media-caption"
                />}
                {canUseViewOnce && <TouchableOpacity
                  onPress={() => setViewOnce(value => !value)}
                  disabled={sending || downloading}
                  style={[styles.viewOnceButton, viewOnce && styles.viewOnceButtonSelected]}
                  accessibilityRole="switch"
                  accessibilityState={{ checked: viewOnce }}
                  accessibilityLabel={viewOnce ? "Désactiver la vue unique" : "Envoyer en vue unique"}
                  testID="messenger-media-view-once"
                >
                  <Ionicons name="eye-outline" size={20} color={viewOnce ? "#fff" : "#b8c4d9"} />
                  <View style={[styles.viewOnceBadge, viewOnce && styles.viewOnceBadgeSelected]}>
                    <Text style={styles.viewOnceBadgeText}>1</Text>
                  </View>
                </TouchableOpacity>}
              </View>}
              <TouchableOpacity
                onPress={confirm}
                disabled={sending || downloading || !composerFiles.length}
                style={[styles.sendButton, confirmLabel && styles.sendButtonWide, sending && styles.sendButtonDisabled]}
                accessibilityRole="button"
                accessibilityLabel={confirmAccessibilityLabel || confirmLabel || "Envoyer les médias"}
                testID="messenger-media-confirm"
              >
                {sending
                  ? <ActivityIndicator color="#fff" size="small" />
                  : confirmLabel
                    ? <><Ionicons name="checkmark" size={19} color="#fff" /><Text style={styles.sendButtonLabel}>{confirmLabel}</Text></>
                    : <Ionicons name="send" size={20} color="#fff" />}
              </TouchableOpacity>
            </View>
          </View>}
          {textEditorOverlay}
          {drawEditorOverlay}
          {stickerPickerOverlay}
        </View>
      </View>
    </Modal>
  );
}
