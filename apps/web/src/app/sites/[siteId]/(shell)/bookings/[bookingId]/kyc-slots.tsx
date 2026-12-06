"use client";

import { slotsOf, type KycDocumentType, type KycPerson } from "@site-saathi/api/modules/kyc/rules";
import { formatDate } from "@site-saathi/i18n/format";
import { Alert, AlertAction, AlertDescription } from "@site-saathi/ui/components/alert";
import { Button } from "@site-saathi/ui/components/button";
import { FieldDescription, FieldLegend, FieldSet } from "@site-saathi/ui/components/field";
import { toast } from "@site-saathi/ui/components/sonner";
import { CameraIcon, CircleAlertIcon, FileUpIcon, RotateCcwIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";

import { SLOT_KEYS, UPLOAD_FAILURE_KEYS } from "@/i18n/kyc-keys";
import { shrinkImage } from "@/lib/kyc-image";
import { KycUploadError, uploadKycDocument, type KycUploadFailure, type KycUploaded } from "@/lib/kyc-upload";

import type { PersonKyc } from "./kyc-section";

const FILE_TYPES = "image/jpeg,image/png,image/webp,application/pdf";

type SlotState =
  | { kind: "idle" }
  | { kind: "preview"; file: File; url: string }
  | { kind: "uploading"; progress: number }
  | { kind: "failed"; failure: KycUploadFailure; file: File };

/** Whose record a photo goes to: a booking's person, or the signed in customer's own. */
type UploadTarget = { bookingId: string; person: KycPerson } | "self";

/**
 * The person sheet's photo slots (spec 0017, AC-5): the Aadhaar and person slots always, the PAN or Form 60 slot only
 * once its choice is saved. A photo shows a local preview before upload; a PDF goes as chosen. A failed or busy upload
 * keeps the slot as it was and offers Retry.
 */
export function KycSlots({
  siteId,
  target,
  kyc,
  onUploaded,
}: {
  siteId: string;
  /** A booking's person, or `self`: a customer's own record (spec 0018, AC-9). */
  target: UploadTarget;
  kyc: PersonKyc;
  onUploaded: (uploaded: KycUploaded) => void;
}) {
  const t = useTranslations("kyc.slots");
  const id = useId();
  const saved = { hasPan: kyc.pan !== null, noPanForm60: kyc.noPanForm60 };
  const slots = slotsOf(saved);
  const choiceLater = !saved.hasPan && !saved.noPanForm60;
  return (
    <FieldSet>
      <FieldLegend id={`${id}-legend`}>{t("title")}</FieldLegend>
      <FieldDescription>{t("hint")}</FieldDescription>
      <ul aria-labelledby={`${id}-legend`} className="flex flex-col divide-y rounded-xl border">
        {slots.map((type) => (
          <SlotRow
            key={type}
            siteId={siteId}
            target={target}
            type={type}
            uploadedAt={kyc.documents[type]?.uploadedAt ?? null}
            onUploaded={onUploaded}
          />
        ))}
      </ul>
      {choiceLater ? <FieldDescription>{t("panLater")}</FieldDescription> : null}
    </FieldSet>
  );
}

function SlotRow({
  siteId,
  target,
  type,
  uploadedAt,
  onUploaded,
}: {
  siteId: string;
  target: UploadTarget;
  type: KycDocumentType;
  uploadedAt: Date | null;
  onUploaded: (uploaded: KycUploaded) => void;
}) {
  const t = useTranslations("kyc.slots");
  const tk = useTranslations("kyc");
  const id = useId();
  const camera = useRef<HTMLInputElement>(null);
  const chooser = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<SlotState>({ kind: "idle" });
  const name = tk(SLOT_KEYS[type]);

  // A preview's object URL lives only while it shows.
  const previewUrl = state.kind === "preview" ? state.url : null;
  useEffect(() => {
    if (!previewUrl) return;
    return () => URL.revokeObjectURL(previewUrl);
  }, [previewUrl]);

  const send = async (file: File) => {
    setState({ kind: "uploading", progress: 0 });
    try {
      const pdf = file.type === "application/pdf";
      const body = pdf
        ? file
        : await shrinkImage(file).catch(() => Promise.reject(new KycUploadError("unsupported_type")));
      const uploaded = await uploadKycDocument({
        siteId,
        type,
        target,
        file: body,
        fileName: `${type}.${pdf ? "pdf" : "jpg"}`,
        onProgress: (progress) => setState({ kind: "uploading", progress }),
      });
      setState({ kind: "idle" });
      toast.success(t("done", { document: name }));
      onUploaded(uploaded);
    } catch (error) {
      setState({ kind: "failed", failure: error instanceof KycUploadError ? error.failure : "failed", file });
    }
  };

  const picked = (input: HTMLInputElement) => {
    const file = input.files?.[0];
    // Cleared, so choosing the same file again still fires a change.
    input.value = "";
    if (!file) return;
    if (file.type === "application/pdf") void send(file);
    else setState({ kind: "preview", file, url: URL.createObjectURL(file) });
  };

  const busy = state.kind === "uploading";
  return (
    <li className="flex flex-col gap-3 px-4 py-3" aria-busy={busy || undefined}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <span id={`${id}-name`} className="font-semibold text-heading">
          {name}
        </span>
        <span className="text-sm text-muted-foreground">
          {uploadedAt ? t("uploaded", { date: formatDate(uploadedAt) }) : t("notUploaded")}
        </span>
      </div>

      {state.kind === "preview" ? (
        <div className="flex flex-col gap-3">
          <p className="text-sm font-semibold text-heading">{t("previewTitle")}</p>
          {/* A local object URL of the photo just taken; next/image cannot load it. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={state.url}
            alt={t("previewAlt")}
            className="max-h-72 w-full rounded-lg border bg-muted object-contain"
          />
          <div className="flex flex-wrap gap-2">
            <Button type="button" onClick={() => void send(state.file)}>
              {t("usePhoto")}
            </Button>
            <Button type="button" variant="outline" onClick={() => camera.current?.click()}>
              <RotateCcwIcon data-icon="inline-start" aria-hidden="true" />
              {t("retake")}
            </Button>
          </div>
        </div>
      ) : null}

      {state.kind === "uploading" ? (
        <div role="status" className="flex flex-col gap-1.5">
          <span className="text-sm text-heading">{t("uploading")}</span>
          <progress
            className="h-2 w-full overflow-hidden rounded-full accent-primary"
            max={1}
            value={state.progress}
            aria-labelledby={`${id}-name`}
          />
        </div>
      ) : null}

      {state.kind === "failed" ? (
        <Alert variant="destructive" role="alert">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription>{tk(UPLOAD_FAILURE_KEYS[state.failure])}</AlertDescription>
          {state.failure === "busy" || state.failure === "failed" ? (
            <AlertAction>
              <Button type="button" variant="outline" size="sm" onClick={() => void send(state.file)}>
                {t("retry")}
              </Button>
            </AlertAction>
          ) : null}
        </Alert>
      ) : null}

      {state.kind !== "preview" ? (
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={() => camera.current?.click()}>
            <CameraIcon data-icon="inline-start" aria-hidden="true" />
            {t("takePhoto")} <span className="sr-only">{name}</span>
          </Button>
          <Button type="button" variant="outline" disabled={busy} onClick={() => chooser.current?.click()}>
            <FileUpIcon data-icon="inline-start" aria-hidden="true" />
            {t("chooseFile")} <span className="sr-only">{name}</span>
          </Button>
        </div>
      ) : null}
      <input
        ref={camera}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => picked(event.currentTarget)}
      />
      <input
        ref={chooser}
        type="file"
        accept={FILE_TYPES}
        hidden
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => picked(event.currentTarget)}
      />
    </li>
  );
}
