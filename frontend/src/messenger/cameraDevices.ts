export type ChatCameraFacing = "environment" | "user";

type CameraMediaDevices = Pick<MediaDevices, "getUserMedia" | "enumerateDevices">;

export async function openCameraForFacing(
  mediaDevices: CameraMediaDevices,
  facing: ChatCameraFacing,
): Promise<MediaStream> {
  const dimensions = { width: { ideal: 720 }, height: { ideal: 1280 } };
  try {
    return await mediaDevices.getUserMedia({
      video: { ...dimensions, facingMode: { exact: facing } },
      audio: false,
    });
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
    return mediaDevices.getUserMedia({
      video: { ...dimensions, deviceId: { exact: candidate.deviceId } },
      audio: false,
    });
  }
}
