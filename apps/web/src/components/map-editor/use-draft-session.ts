"use client";

import { parseMapDoc, type MapDoc } from "@site-saathi/api/modules/maps/doc";
import type { MapErrorDetail } from "@site-saathi/api/modules/maps/errors";
import { toast } from "@site-saathi/ui/components/sonner";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { mapErrorOf, type MapRefusal } from "@/lib/map-errors";
import { useSiteEvents } from "@/lib/site-events";
import { useTRPC } from "@/utils/trpc";

import {
  clearBackup,
  DocTooLargeError,
  readBackup,
  setBackupAside,
  useAutosave,
  type DraftBackup,
  type RefusalOutcome,
} from "./autosave";
import { clearLockToken, lockOnce, writeLockToken } from "./lock-token";
import type { EditorStore } from "./store";

/** What the bar under the top bar says while this tab does not hold the lock. */
export type SessionBanner =
  /** Another admin holds the lock; Take over asks for confirmation (AC-16). */
  | { kind: "held"; name: string; seenAt: Date }
  /** Nobody holds it any more; editing can start without a confirmation. */
  | { kind: "free" }
  /** This tab lost the lock or the draft; `canTakeOver` while the draft is still open. */
  | { kind: "ended"; text: string; canTakeOver: boolean };

/** A refused call, in words, and whether it ends editing in this tab. */
export function useRefusalText() {
  const t = useTranslations("mapEditor.errors");
  return (refusal: MapRefusal | null): { text: string; readOnly: boolean } => {
    switch (refusal?.reason) {
      case "lock_lost":
        return { text: t("lockLost"), readOnly: true };
      case "stale_revision":
        return { text: t("staleRevision"), readOnly: true };
      case "not_draft":
        return { text: t("notDraft"), readOnly: true };
      case "site_closed":
        return { text: t("siteClosed"), readOnly: true };
      case "not_ready":
        return { text: t("notReady"), readOnly: false };
      case "invalid_doc":
        return { text: t("invalidDoc"), readOnly: false };
      case "doc_too_large":
        return { text: t("docTooLarge"), readOnly: false };
      case "checks_failed":
        return { text: t("checksFailed"), readOnly: false };
      case "plot_changed": {
        const detail = refusal.detail as Extract<MapErrorDetail, { number: string; status: string }> | null;
        const values = { number: detail?.number ?? "" };
        const key = detail?.status === "held" ? "plotHeld" : detail?.status === "booked" ? "plotBooked" : "plotChanged";
        return { text: t(key, values), readOnly: false };
      }
      default:
        return { text: "", readOnly: false };
    }
  };
}

const refusalOf = (error: unknown): MapRefusal | null =>
  error instanceof DocTooLargeError ? { reason: "doc_too_large", detail: null } : mapErrorOf(error);

/**
 * The open draft's edit session (spec 0007, AC-16 to AC-18): takes the lock on open, saves through
 * autosave, turns read only when the lock or the draft is gone (at a save, a heartbeat, or a live
 * `map.draft_changed` event), takes over with a fresh copy of the draft, offers the browser backup back,
 * and frees the lock when the editor closes.
 */
export function useDraftSession({
  siteId,
  layoutMapId,
  store,
}: {
  siteId: string;
  layoutMapId: string;
  store: EditorStore;
}) {
  const t = useTranslations("mapEditor");
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const refusalText = useRefusalText();
  const lockToken = useRef<string | null>(null);
  const [banner, setBanner] = useState<SessionBanner | null>(null);
  const [backup, setBackup] = useState<DraftBackup | null>(null);

  const lock = useMutation(trpc.maps.lock.mutationOptions());
  const saveDraft = useMutation(trpc.maps.saveDraft.mutationOptions());
  const heartbeat = useMutation(trpc.maps.heartbeat.mutationOptions());
  const unlock = useMutation(trpc.maps.unlock.mutationOptions());

  /** Who holds the lock now, as the map page shows it. */
  const readLock = async () => {
    const overview = await queryClient.fetchQuery({ ...trpc.maps.overview.queryOptions({ siteId }), staleTime: 0 });
    return overview.draft?.layoutMapId === layoutMapId
      ? { open: true, lock: overview.draft.lock }
      : { open: false, lock: null };
  };

  /** Forget this tab's lock token, in this tab and in sessionStorage. */
  const forgetLock = () => {
    clearLockToken(layoutMapId);
    lockToken.current = null;
  };

  const endEditing = (next: SessionBanner) => {
    store.getState().setReadOnly(true);
    forgetLock();
    setBanner(next);
  };

  /** The lock went to someone else, or to this admin's other tab (AC-16). */
  const lockLost = async () => {
    endEditing({ kind: "ended", text: t("errors.lockLost"), canTakeOver: true });
    try {
      const { open, lock: holder } = await readLock();
      if (!open) setBanner({ kind: "ended", text: t("errors.notDraft"), canTakeOver: false });
      else if (holder?.mine) setBanner({ kind: "ended", text: t("errors.otherTab"), canTakeOver: true });
      else if (holder?.holderName)
        setBanner({ kind: "ended", text: t("errors.tookOver", { name: holder.holderName }), canTakeOver: true });
    } catch {
      // The generic message stays.
    }
  };

  /** A refused save, heartbeat, or publish: ends editing when it must, and says why. */
  const handleRefusal = (error: unknown, fallback: string): { text: string; outcome: RefusalOutcome } => {
    const refusal = refusalOf(error);
    if (refusal?.reason === "lock_lost") {
      void lockLost();
      return { text: t("errors.lockLost"), outcome: "stop" };
    }
    const { text, readOnly } = refusalText(refusal);
    if (readOnly) {
      endEditing({ kind: "ended", text, canTakeOver: false });
      return { text, outcome: "stop" };
    }
    if (refusal?.reason === "invalid_doc" || refusal?.reason === "doc_too_large") return { text, outcome: "pause" };
    return { text: text || fallback, outcome: "retry" };
  };

  const autosave = useAutosave(store, layoutMapId, lockToken, {
    save: (doc: MapDoc, baseRevision, token) =>
      saveDraft.mutateAsync({ siteId, layoutMapId, lockToken: token, baseRevision, doc }),
    heartbeat: (token) => heartbeat.mutateAsync({ siteId, layoutMapId, lockToken: token }),
    onRefused: (error) => {
      const { text, outcome } = handleRefusal(error, t("errors.saveFailed"));
      if (outcome === "pause") toast.error(text);
      return outcome;
    },
  });

  /**
   * A browser copy from the revision on screen is offered back; one from an older revision is set aside,
   * never applied, because the draft changed since (AC-17). A copy in an older document format is upgraded
   * first (spec 0008, AC-20); one that no longer reads at all is set aside too.
   */
  const offerBackup = async () => {
    const kept = await readBackup(layoutMapId);
    if (!kept) return;
    const state = store.getState();
    const parsed = parseMapDoc(kept.doc, state.canvas);
    if (!parsed.ok || kept.baseRevision !== state.revision) {
      await setBackupAside(layoutMapId, kept);
      await clearBackup(layoutMapId);
      toast.info(t("restore.setAside"));
    } else if (JSON.stringify(parsed.doc) === JSON.stringify(state.doc)) {
      await clearBackup(layoutMapId);
    } else {
      setBackup({ ...kept, doc: parsed.doc });
    }
  };

  const startEditing = (token: string) => {
    lockToken.current = token;
    writeLockToken(layoutMapId, token);
    store.getState().setReadOnly(false);
    autosave.resume();
    setBanner(null);
    void offerBackup();
  };

  // Opening the draft takes its lock; the same admin's older tab loses it (AC-16). Leaving the editor
  // saves what is left and frees the lock.
  const open = useEffectEvent(async (isCancelled: () => boolean) => {
    try {
      const { lockToken: token } = await lockOnce(layoutMapId, () => lock.mutateAsync({ siteId, layoutMapId }));
      if (!isCancelled()) startEditing(token);
    } catch (error) {
      if (isCancelled()) return;
      const refusal = mapErrorOf(error);
      if (refusal?.reason === "locked_by_other") {
        const detail = refusal.detail as Extract<MapErrorDetail, { holderName: string }> | null;
        setBanner({ kind: "held", name: detail?.holderName ?? "", seenAt: new Date(detail?.seenAt ?? Date.now()) });
      } else {
        setBanner({ kind: "ended", text: refusalText(refusal).text || t("status.loadFailed"), canTakeOver: false });
      }
    }
  });
  const leave = useEffectEvent(() => {
    const token = lockToken.current;
    if (!token) return;
    // The lock is freed below, so the map page must not find this token (its Discard would get lock_lost).
    // The last save still has it in `lockToken`.
    clearLockToken(layoutMapId);
    void autosave.saveNow().finally(() => unlock.mutate({ siteId, layoutMapId, lockToken: token }));
  });
  useEffect(() => {
    let cancelled = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- `open` sets state only after its await
    void open(() => cancelled);
    return () => {
      cancelled = true;
      leave();
    };
  }, [layoutMapId]);

  /**
   * Take over (AC-16), or start editing once nobody holds the lock: the editor reloads the draft as last
   * saved, because the former holder may have saved since this copy was loaded.
   */
  const [takingOver, setTakingOver] = useState(false);
  const takeOver = async (force: boolean) => {
    setTakingOver(true);
    try {
      const { lockToken: token } = await lock.mutateAsync({ siteId, layoutMapId, takeOver: force });
      const draft = await queryClient.fetchQuery({
        ...trpc.maps.draft.queryOptions({ siteId, layoutMapId }),
        staleTime: 0,
      });
      store.getState().loadServerDraft(draft.doc as MapDoc, draft.revision);
      startEditing(token);
    } catch (error) {
      const refusal = mapErrorOf(error);
      if (refusal?.reason === "locked_by_other") {
        const detail = refusal.detail as Extract<MapErrorDetail, { holderName: string }> | null;
        setBanner({ kind: "held", name: detail?.holderName ?? "", seenAt: new Date(detail?.seenAt ?? Date.now()) });
      } else if (refusal?.reason === "not_draft") {
        setBanner({ kind: "ended", text: t("errors.notDraft"), canTakeOver: false });
      } else {
        toast.error(t("takeover.failed"));
      }
    } finally {
      setTakingOver(false);
    }
  };

  // Live: a lock change checks this tab's lock at once (instead of at the next heartbeat), and a reader
  // sees who holds it now; a discarded or published draft ends the session.
  const watchLock = async () => {
    try {
      const { open: stillOpen, lock: holder } = await readLock();
      if (!stillOpen) setBanner({ kind: "ended", text: t("errors.notDraft"), canTakeOver: false });
      else if (!holder) setBanner({ kind: "free" });
      else if (!holder.mine) setBanner({ kind: "held", name: holder.holderName, seenAt: new Date(holder.seenAt) });
    } catch {
      // The banner stays as it was until the next event.
    }
  };
  useSiteEvents(siteId, {
    onEvent: (event) => {
      if ((event.type !== "map.draft_changed" && event.type !== "map.published") || event.layoutMapId !== layoutMapId)
        return;
      const editing = lockToken.current !== null && !store.getState().readOnly;
      if (event.type === "map.published" || event.change === "discarded") {
        if (!editing) endEditing({ kind: "ended", text: t("errors.notDraft"), canTakeOver: false });
        return;
      }
      if (event.change !== "lock") return;
      if (editing) void autosave.checkLock();
      else if (banner?.kind !== "ended" || banner.canTakeOver) void watchLock();
    },
    onSync: () => {
      if (lockToken.current !== null && !store.getState().readOnly) void autosave.checkLock();
    },
  });

  return {
    banner,
    lockToken,
    /** A publish frees the lock on the server, so the tab forgets its token. */
    forgetLock,
    saveNow: autosave.saveNow,
    handleRefusal,
    takeOver,
    takingOver,
    /** A newer unsaved copy this browser kept, offered back (AC-17). */
    backup,
    restoreBackup: () => {
      if (backup) store.getState().restoreDoc(backup.doc);
      setBackup(null);
    },
    dropBackup: () => {
      void clearBackup(layoutMapId);
      setBackup(null);
    },
  };
}
