export type ChatCameraFacing = "environment" | "user";

type CameraMediaDevices = Pick<MediaDevices, "getUserMedia" | "enumerateDevices">;

export type CameraZoomRange = { min: number; max: number; step: number };

type RawZoomCapability =
  | number[]
  | { min?: number; max?: number; step?: number };

export function getCameraZoomRange(stream: MediaStream): CameraZoomRange | null {
  const track = stream.getVideoTracks()[0];
  if (!track || typeof track.getCapabilities !== "function") return null;
  let capabilities: MediaTrackCapabilities & { zoom?: RawZoomCapability };
  try {
    capabilities = track.getCapabilities() as MediaTrackCapabilities & { zoom?: RawZoomCapability };
  } catch {
    return null;
  }
  const raw = capabilities.zoom;
  if (!raw) return null;

  let min: number;
  let max: number;
  let step = 0.1;
  if (Array.isArray(raw)) {
    if (raw.length < 2) return null;
    min = Number(raw[0]);
    max = Number(raw[1]);
  } else if (typeof raw === "object") {
    min = Number(raw.min);
    max = Number(raw.max);
    if (Number.isFinite(Number(raw.step)) && Number(raw.step) > 0) {
      step = Number(raw.step);
    }
  } else {
    return null;
  }

  if (!Number.isFinite(min) || !Number.isFinite(max) || max < min) return null;
  return { min, max, step };
}

export async function setCameraZoom(stream: MediaStream, targetZoom: number): Promise<number> {
  const track = stream.getVideoTracks()[0];
  const range = getCameraZoomRange(stream);
  if (!track || !range) return 1;
  const clamped = Math.max(range.min, Math.min(range.max, targetZoom));
  const rounded = Math.round(clamped * 100) / 100;
  try {
    await track.applyConstraints({ advanced: [{ zoom: rounded } as MediaTrackConstraintSet] });
    return rounded;
  } catch {
    try {
      await track.applyConstraints({ zoom: rounded } as MediaTrackConstraints);
      return rounded;
    } catch {
      return 1;
    }
  }
}

export async function resetCameraZoom(stream: MediaStream): Promise<number> {
  const range = getCameraZoomRange(stream);
  if (!range) return 1;
  // Prefer a true 1× view, or the least zoomed value the camera supports.
  const normalZoom = Math.max(range.min, Math.min(1, range.max));
  return setCameraZoom(stream, normalZoom);
}

export function defaultCameraVideoConstraints(facing: ChatCameraFacing): MediaTrackConstraints {
  // Use natural 4:3 full-sensor dimensions instead of inverted portrait values
  // so Android Chrome does not crop the sensor into a zoomed-in strip.
  return {
    facingMode: { ideal: facing },
    width: { ideal: 1280 },
    height: { ideal: 960 },
    zoom: { ideal: 1 },
  } as MediaTrackConstraints;
}

export async function openCameraForFacing(
  mediaDevices: CameraMediaDevices,
  facing: ChatCameraFacing,
): Promise<MediaStream> {
  const dimensions = { width: { ideal: 1280 }, height: { ideal: 960 } };
  try {
    const stream = await mediaDevices.getUserMedia({
      video: { ...dimensions, facingMode: { exact: facing }, zoom: { ideal: 1 } } as MediaTrackConstraints,
      audio: false,
    });
    await resetCameraZoom(stream);
    return stream;
  } catch (exactError) {
    const devices = await mediaDevices.enumerateDevices().catch(() => []);
    const isFront = facing === "user";
    const labelPattern = isFront
      ? /front|user|selfie|avant/i
      : /back|rear|environment|arrière|arriere|main/i;
    const candidate = devices.find(device =>
      device.kind === "videoinput" && device.deviceId && labelPattern.test(device.label),
    );
    if (!candidate) throw exactError;
    const stream = await mediaDevices.getUserMedia({
      video: { ...dimensions, deviceId: { exact: candidate.deviceId }, zoom: { ideal: 1 } } as MediaTrackConstraints,
      audio: false,
    });
    await resetCameraZoom(stream);
    return stream;
  }
}
