export type MultipartProgress = (loaded: number, total: number) => void;

export function sendMultipartUpload<T>(
  url: string,
  body: FormData,
  headers: Record<string, string>,
  withCredentials: boolean,
  onProgress: MultipartProgress,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.withCredentials = withCredentials;
    Object.entries(headers).forEach(([name, value]) => xhr.setRequestHeader(name, value));
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded, event.total);
    };
    xhr.onerror = () => reject(new Error("Connexion interrompue pendant le transfert."));
    xhr.ontimeout = () => reject(new Error("Le transfert a expiré."));
    xhr.onabort = () => reject(new Error("Transfert interrompu."));
    xhr.onload = () => {
      let data: any = null;
      try {
        data = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        data = xhr.responseText;
      }
      if (xhr.status < 200 || xhr.status >= 300) {
        const message = typeof data?.detail === "string"
          ? data.detail
          : typeof data?.msg === "string"
            ? data.msg
            : typeof data?.message === "string"
              ? data.message
              : `Upload failed (${xhr.status})`;
        reject({ detail: message, status: xhr.status });
        return;
      }
      resolve(data as T);
    };
    xhr.send(body);
  });
}
