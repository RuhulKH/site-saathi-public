import type { KycDocumentType, KycPerson } from "@site-saathi/api/modules/kyc/rules";

import { getApiBaseUrl } from "./server-url";

/** Why `POST /kyc/documents` refused an upload (spec 0017, API surface), or `failed` for anything else. */
export const KYC_UPLOAD_FAILURES = [
  "too_large",
  "unsupported_type",
  "empty",
  "slot_not_allowed",
  "locked_verified",
  "no_co_applicant",
  "no_customer",
  "rate_limited",
  "busy",
  "failed",
] as const;
export type KycUploadFailure = (typeof KYC_UPLOAD_FAILURES)[number];

export class KycUploadError extends Error {
  constructor(readonly failure: KycUploadFailure) {
    super(`KYC upload failed: ${failure}`);
    this.name = "KycUploadError";
  }
}

export type KycUploaded = { documentId: string; fileId: string; uploadedAt: string; version: number };

function failureOf(response: unknown): KycUploadFailure {
  const error = (response as { error?: unknown } | null)?.error;
  return (KYC_UPLOAD_FAILURES as readonly unknown[]).includes(error) ? (error as KycUploadFailure) : "failed";
}

/**
 * Uploads one KYC photo or PDF (spec 0017, AC-5) to `POST /kyc/documents` with the session cookie, reporting progress
 * from 0 to 1 (fetch cannot report upload progress, so this uses XMLHttpRequest). The routing rides in the query
 * string, so the server refuses a caller before reading the file. Resolves the new document and the person's version.
 */
export function uploadKycDocument(input: {
  siteId: string;
  type: KycDocumentType;
  target: { bookingId: string; person: KycPerson } | "self";
  file: Blob;
  fileName: string;
  onProgress?: (fraction: number) => void;
}): Promise<KycUploaded> {
  return new Promise((resolve, reject) => {
    const url = new URL("/kyc/documents", getApiBaseUrl());
    url.searchParams.set("siteId", input.siteId);
    url.searchParams.set("type", input.type);
    if (input.target === "self") {
      url.searchParams.set("self", "1");
    } else {
      url.searchParams.set("bookingId", input.target.bookingId);
      url.searchParams.set("person", input.target.person);
    }
    const body = new FormData();
    body.append("file", input.file, input.fileName);

    const request = new XMLHttpRequest();
    request.open("POST", url);
    request.withCredentials = true;
    request.responseType = "json";
    request.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) input.onProgress?.(event.loaded / event.total);
    });
    request.addEventListener("load", () => {
      const response = request.response as KycUploaded | null;
      if (request.status === 201 && typeof response?.fileId === "string") {
        resolve(response);
        return;
      }
      reject(new KycUploadError(failureOf(request.response)));
    });
    request.addEventListener("error", () => reject(new KycUploadError("failed")));
    request.addEventListener("abort", () => reject(new KycUploadError("failed")));
    request.send(body);
  });
}
