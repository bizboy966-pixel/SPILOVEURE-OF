const VOICE_MIME_PREFERENCES = [
  "audio/mp4;codecs=mp4a.40.2",
  "audio/mp4",
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/ogg;codecs=opus",
] as const;

export function voiceHoldMovement(startY: number, currentY: number, lockDistance = 72) {
  if (!Number.isFinite(startY) || !Number.isFinite(currentY)) {
    return { translateY: 0, reachedLock: false };
  }
  const upwardDistance = Math.max(0, startY - currentY);
  return {
    translateY: upwardDistance === 0 ? 0 : -Math.min(upwardDistance, lockDistance),
    reachedLock: upwardDistance >= lockDistance,
  };
}

export function supportedVoiceMimeType(isTypeSupported?: (mimeType: string) => boolean): string | undefined {
  if (typeof isTypeSupported !== "function") return undefined;
  return VOICE_MIME_PREFERENCES.find(mimeType => {
    try { return isTypeSupported(mimeType); } catch { return false; }
  });
}

type VoiceTrack = { stop: () => void };
type VoiceStream = { getTracks: () => VoiceTrack[] };
type VoiceRecorder = MediaRecorder & { ondataavailable: ((event: BlobEvent) => void) | null };
type VoiceRecorderConstructor = {
  new (stream: MediaStream, options?: MediaRecorderOptions): VoiceRecorder;
  isTypeSupported?: (mimeType: string) => boolean;
};

export function stopVoiceStream(stream: VoiceStream | null | undefined): void {
  try {
    stream?.getTracks().forEach(track => {
      try { track.stop(); } catch { /* Continue releasing the other tracks. */ }
    });
  } catch { /* A broken stream must not prevent audio-context cleanup. */ }
}

export async function openVoiceCapture(
  mediaDevices: Pick<MediaDevices, "getUserMedia">,
  Recorder: VoiceRecorderConstructor,
) {
  const stream = await mediaDevices.getUserMedia({ audio: true });
  try {
    const mimeType = supportedVoiceMimeType(Recorder.isTypeSupported);
    const recorder = new Recorder(stream, mimeType ? { mimeType } : undefined);
    const chunks: BlobPart[] = [];
    recorder.ondataavailable = event => {
      if (event.data && event.data.size > 0) chunks.push(event.data);
    };
    return { stream, recorder, chunks, mimeType };
  } catch (error) {
    stopVoiceStream(stream);
    throw error;
  }
}

export function voiceRecordingBlob(chunks: BlobPart[], recorderMimeType = ""): Blob {
  const chunkMimeType = chunks.find((chunk): chunk is Blob => chunk instanceof Blob && Boolean(chunk.type))?.type;
  return new Blob(chunks, { type: recorderMimeType || chunkMimeType || "audio/webm" });
}

export function voiceRecordingErrorMessage(error: unknown): string {
  const name = (error as { name?: string } | null)?.name || "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "L’accès au microphone est refusé. Autorisez-le dans les réglages du navigateur puis réessayez.";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "Aucun microphone n’a été détecté sur cet appareil.";
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return "Le microphone est déjà utilisé ou indisponible. Fermez l’autre application puis réessayez.";
  }
  if (name === "OverconstrainedError") {
    return "Le microphone ne prend pas en charge les réglages demandés.";
  }
  const message = (error as { message?: string } | null)?.message?.trim();
  return message
    ? `Impossible de démarrer l’enregistrement vocal : ${message}`
    : "Impossible de démarrer le microphone. Vérifiez les autorisations puis réessayez.";
}
