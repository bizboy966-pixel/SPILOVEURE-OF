import { rotatedDimensions, type MediaEdit } from "./mediaEditing";
import { CHAT_FILE_LIMIT } from "./mediaFiles";

const cropChanged = (edit: MediaEdit) =>
  edit.rotation !== 0
  || edit.mirrored
  || edit.crop.x !== 0
  || edit.crop.y !== 0
  || edit.crop.width !== 1
  || edit.crop.height !== 1;

export function videoNeedsProcessing(edit: MediaEdit, _hd?: boolean): boolean {
  return cropChanged(edit);
}

function drawCroppedFrame(
  context: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  edit: MediaEdit,
  canvasWidth: number,
  canvasHeight: number,
) {
  const sourceWidth = video.videoWidth;
  const sourceHeight = video.videoHeight;
  const oriented = rotatedDimensions(sourceWidth, sourceHeight, edit.rotation);
  const scaleX = canvasWidth / Math.max(1, edit.crop.width * oriented.width);
  const scaleY = canvasHeight / Math.max(1, edit.crop.height * oriented.height);
  const cropLeft = -oriented.width / 2 + edit.crop.x * oriented.width;
  const cropTop = -oriented.height / 2 + edit.crop.y * oriented.height;

  context.clearRect(0, 0, canvasWidth, canvasHeight);
  context.save();
  context.translate(-cropLeft * scaleX, -cropTop * scaleY);
  context.scale(scaleX, scaleY);
  context.rotate(edit.rotation * Math.PI / 180);
  context.scale(edit.mirrored ? -1 : 1, 1);
  context.drawImage(video, -sourceWidth / 2, -sourceHeight / 2, sourceWidth, sourceHeight);
  context.restore();
}

export async function makeEditedVideo(
  file: File,
  edit: MediaEdit,
  hd: boolean,
  maxOutputBytes: number | null = CHAT_FILE_LIMIT,
): Promise<File> {
  if (typeof document === "undefined" || typeof window === "undefined") return file;
  if (!videoNeedsProcessing(edit, hd)) return file;
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    throw new Error("Ce navigateur ne permet pas de recadrer la vidéo. Vous pouvez envoyer le fichier original.");
  }

  const sourceUrl = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.preload = "auto";
  video.playsInline = true;
  video.crossOrigin = "anonymous";
  const canvas = document.createElement("canvas");
  let canvasStream: MediaStream | null = null;
  let sourceStream: MediaStream | null = null;
  let audioContext: AudioContext | null = null;
  let recorder: MediaRecorder | null = null;
  let animationFrame = 0;
  let playbackError: unknown;

  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => resolve();
      video.onerror = () => reject(new Error("Impossible de lire cette vidéo pour la recadrer."));
      video.src = sourceUrl;
      video.load();
      video.play().catch(error => { playbackError = error; });
    });

    if (!video.videoWidth || !video.videoHeight || !Number.isFinite(video.duration)) {
      throw new Error("Les dimensions de cette vidéo ne sont pas disponibles.");
    }
    const oriented = rotatedDimensions(video.videoWidth, video.videoHeight, edit.rotation);
    const cropWidth = Math.max(1, oriented.width * edit.crop.width);
    const cropHeight = Math.max(1, oriented.height * edit.crop.height);
    const maxDimension = hd ? 1920 : 1280;
    const scale = Math.min(1, maxDimension / Math.max(cropWidth, cropHeight));
    canvas.width = Math.max(1, Math.round(cropWidth * scale));
    canvas.height = Math.max(1, Math.round(cropHeight * scale));

    const context = canvas.getContext("2d");
    if (!context) throw new Error("Le recadrage vidéo n’est pas disponible dans ce navigateur.");
    const captureCanvas = canvas as HTMLCanvasElement & { captureStream?: (frameRate?: number) => MediaStream };
    if (typeof captureCanvas.captureStream !== "function") {
      throw new Error("Ce navigateur ne permet pas de recadrer la vidéo. Vous pouvez envoyer le fichier original.");
    }
    canvasStream = captureCanvas.captureStream(30);

    const captureSource = video as HTMLVideoElement & {
      captureStream?: () => MediaStream;
      mozCaptureStream?: () => MediaStream;
    };
    const capture = captureSource.captureStream || captureSource.mozCaptureStream;
    if (capture) sourceStream = capture.call(video);
    let audioTracks = sourceStream?.getAudioTracks() || [];

    const AudioContextConstructor = window.AudioContext
      || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (AudioContextConstructor) {
      try {
        audioContext = new AudioContextConstructor();
        const audioSource = audioContext.createMediaElementSource(video);
        const audioDestination = audioContext.createMediaStreamDestination();
        audioSource.connect(audioDestination);
        await audioContext.resume();
        audioTracks = audioDestination.stream.getAudioTracks();
      } catch {
        audioContext?.close().catch(() => {});
        audioContext = null;
      }
    }
    audioTracks.forEach(track => canvasStream?.addTrack(track));

    const mimeCandidates = [
      "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
      "video/mp4",
      "video/webm;codecs=vp9,opus",
      "video/webm;codecs=vp8,opus",
      "video/webm",
    ];
    const mimeType = mimeCandidates.find(type => MediaRecorder.isTypeSupported(type));
    if (!mimeType) throw new Error("Aucun format vidéo réencodable n’est pris en charge par ce navigateur.");
    const audioBitrate = hd ? 128_000 : 96_000;
    const outputBudgetBitrate = maxOutputBytes === null
      ? Number.POSITIVE_INFINITY
      : maxOutputBytes * 8 * 0.82 / Math.max(1, video.duration);
    const videoBitrate = Math.max(
      256_000,
      Math.min(hd ? 6_000_000 : 2_500_000, outputBudgetBitrate - audioBitrate),
    );
    recorder = new MediaRecorder(canvasStream, {
      mimeType,
      videoBitsPerSecond: videoBitrate,
      audioBitsPerSecond: audioBitrate,
    });

    const renderFrame = () => {
      if (video.readyState >= 2) drawCroppedFrame(context, video, edit, canvas.width, canvas.height);
      if (!video.ended && !video.error) animationFrame = window.requestAnimationFrame(renderFrame);
    };
    renderFrame();

    const outputBlob = await new Promise<Blob>((resolve, reject) => {
      const chunks: Blob[] = [];
      let settled = false;
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        reject(error);
      };
      recorder!.ondataavailable = event => {
        if (event.data.size) chunks.push(event.data);
      };
      recorder!.onerror = () => fail(new Error("Le réencodage vidéo a échoué."));
      recorder!.onstop = () => {
        if (settled) return;
        settled = true;
        if (!chunks.length) {
          reject(new Error("Aucune vidéo recadrée n’a été produite."));
          return;
        }
        resolve(new Blob(chunks, { type: recorder?.mimeType || mimeType }));
      };
      video.onended = () => {
        if (recorder?.state === "recording") recorder.stop();
      };
      video.onerror = () => fail(new Error("La lecture de la vidéo s’est interrompue pendant le recadrage."));
      recorder!.start(1000);
      if (video.ended || video.currentTime > 0.05 && video.currentTime < video.duration - 0.05) video.currentTime = 0;
      if (video.paused || playbackError) {
        video.play().catch(() => fail(new Error("Impossible de démarrer le recadrage de cette vidéo.")));
      }
    });

    const type = (outputBlob.type || mimeType).split(";")[0];
    const extension = type.includes("mp4") ? ".mp4" : ".webm";
    const base = file.name.replace(/\.[^.]+$/, "");
    return new File([outputBlob], `${base}-recadree${extension}`, { type, lastModified: Date.now() });
  } finally {
    window.cancelAnimationFrame(animationFrame);
    if (recorder?.state === "recording") recorder.stop();
    canvasStream?.getTracks().forEach(track => track.stop());
    sourceStream?.getTracks().forEach(track => track.stop());
    video.pause();
    video.removeAttribute("src");
    video.load();
    if (audioContext && audioContext.state !== "closed") await audioContext.close().catch(() => {});
    URL.revokeObjectURL(sourceUrl);
  }
}
