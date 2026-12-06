import { getApiBaseUrl } from "./server-url";

/** Why `POST /files` refused an upload, as the screen words it. */
export type UploadFailure = "too_large" | "unsupported_type" | "failed";

export class UploadError extends Error {
  constructor(readonly failure: UploadFailure) {
    super(`upload failed: ${failure}`);
    this.name = "UploadError";
  }
}

/**
 * Uploads one file to `POST /files?kind=&siteId=` with the session cookie, reporting progress from
 * 0 to 1 (fetch cannot report upload progress, so this uses XMLHttpRequest). Resolves the new file id.
 */
export function uploadFile(input: {
  kind: string;
  siteId: string;
  file: File;
  onProgress?: (fraction: number) => void;
}): Promise<{ id: string }> {
  return new Promise((resolve, reject) => {
    const url = new URL("/files", getApiBaseUrl());
    url.searchParams.set("kind", input.kind);
    url.searchParams.set("siteId", input.siteId);
    const body = new FormData();
    body.append("file", input.file);

    const request = new XMLHttpRequest();
    request.open("POST", url);
    request.withCredentials = true;
    request.responseType = "json";
    request.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) input.onProgress?.(event.loaded / event.total);
    });
    request.addEventListener("load", () => {
      if (request.status === 201 && typeof request.response?.id === "string") {
        resolve({ id: request.response.id as string });
        return;
      }
      reject(
        new UploadError(request.status === 413 ? "too_large" : request.status === 415 ? "unsupported_type" : "failed"),
      );
    });
    request.addEventListener("error", () => reject(new UploadError("failed")));
    request.addEventListener("abort", () => reject(new UploadError("failed")));
    request.send(body);
  });
}
