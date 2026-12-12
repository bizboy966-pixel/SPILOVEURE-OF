export type ChatCameraFacing = "environment" | "user";

type CameraMediaDevices = Pick<MediaDevices, "getUserMedia" | "enumerateDevices">;

export async function resetCameraZoom(stream: MediaStream): Promise<void> {
  const track = stream.getVideoTracks()[0];
  if (!track || typeof track.getCapabilities !== "function") return;
  let capabilities: MediaTrackCapabilities & { zoom?: number[] };
  try {
    capabilities = track.getCapabilities() as MediaTrackCapabilities & { zoom?: number[] };
  } catch {
    return;
  }
  const range = capabilities.zoom;
  if (!range || range.length < 2) return;
  const min = Number(range[0]);
  const max = Number(range[1]);
  if (!Number.isFinite(min) || !Number.isFinite(max)) return;

  // Prefer a true 1× view, or the least zoomed value the camera supports.
  const zoom = Math.max(min, Math.min(1, max));
  try {
    await track.applyConstraints({ advanced: [{ zoom } as MediaTrackConstraintSet] });
  } catch {
    // Many browsers do not expose hardware zoom; their native 1× view is fine.
  }
}

export async function openCameraForFacing(
  mediaDevices: CameraMediaDevices,
  facing: ChatCameraFacing,
): Promise<MediaStream> {
  const dimensions = { width: { ideal: 720 }, height: { ideal: 1280 } };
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
