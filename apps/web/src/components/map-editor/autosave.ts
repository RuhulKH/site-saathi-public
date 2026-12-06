"use client";

import type { MapDoc } from "@site-saathi/api/modules/maps/doc";
import {
  AUTOSAVE_DEBOUNCE_MS,
  AUTOSAVE_MAX_WAIT_MS,
  LOCK_HEARTBEAT_MS,
  MAX_DOC_BYTES,
} from "@site-saathi/api/modules/maps/rules";
import { useEffect, useRef, useState, type RefObject } from "react";

import type { EditorStore } from "./store";

// Spec 0007, Editor architecture: saves 2 seconds after the last change and at least every 10 seconds,
// retries a failed save after 2, 4, 8, … up to 30 seconds, sends the lock heartbeat every 30 seconds,
// and keeps the unsaved document in this browser (IndexedDB) until a save takes it (AC-16, AC-17).

/** The unsaved document as this browser kept it, and the server revision it was built on. */
export type DraftBackup = { baseRevision: number; doc: MapDoc; savedAt: number };

const BACKUP_DB = "site-saathi-map-editor";
const BACKUP_STORE = "drafts";
/** How long a burst of changes waits before the backup is written. */
const BACKUP_DEBOUNCE_MS = 300;
const RETRY_FIRST_MS = 2000;
const RETRY_MAX_MS = 30_000;

let opening: Promise<IDBDatabase | null> | null = null;

/** The backup database, or null where IndexedDB is blocked (a private window, site data off). */
function openBackups(): Promise<IDBDatabase | null> {
  opening ??= new Promise((resolve) => {
    try {
      const request = indexedDB.open(BACKUP_DB, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(BACKUP_STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return opening;
}

async function inStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  const db = await openBackups();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const transaction = db.transaction(BACKUP_STORE, mode);
      const request = run(transaction.objectStore(BACKUP_STORE));
      transaction.oncomplete = () => resolve(request.result ?? null);
      transaction.onerror = () => resolve(null);
      transaction.onabort = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export const readBackup = (layoutMapId: string) =>
  inStore("readonly", (store) => store.get(layoutMapId)) as Promise<DraftBackup | null>;
export const writeBackup = (layoutMapId: string, backup: DraftBackup) =>
  inStore("readwrite", (store) => store.put(backup, layoutMapId));
export const clearBackup = (layoutMapId: string) => inStore("readwrite", (store) => store.delete(layoutMapId));
/** A backup made from an older revision: kept, never applied, so nothing a teammate saved is overwritten. */
export const setBackupAside = (layoutMapId: string, backup: DraftBackup) =>
  inStore("readwrite", (store) => store.put(backup, `${layoutMapId}:aside`));

/** Whether the document is over the 2 MB cap; such a save is refused before it is sent. */
export const docTooLarge = (doc: MapDoc) => new TextEncoder().encode(JSON.stringify(doc)).length > MAX_DOC_BYTES;

export type AutosaveCallbacks = {
  save: (doc: MapDoc, baseRevision: number, lockToken: string) => Promise<{ revision: number }>;
  heartbeat: (lockToken: string) => Promise<unknown>;
  /**
   * A refused save or heartbeat, and what saving does next: `stop` until the editor holds a lock again
   * (the lock is lost, the revision is stale, the draft is gone), `pause` until the document changes (it
   * is invalid or too large), or `retry` with backoff (a dropped connection).
   */
  onRefused: (error: unknown) => RefusalOutcome;
};

export type RefusalOutcome = "stop" | "pause" | "retry";

export type Autosave = {
  /** Saves at once (Ctrl+S, Save, before a publish); true when the server holds the document on screen. */
  saveNow(): Promise<boolean>;
  /** A change happened: save 2 seconds after the last one, never later than 10 seconds after the first. */
  schedule(): void;
  /** Checks the lock at once, as after a live `map.draft_changed` event: true while this tab holds it. */
  checkLock(): Promise<boolean>;
  /** Saving may start again: after a takeover the editor holds a new lock. */
  resume(): void;
  /** Sends the heartbeat if this tab holds the lock. */
  beat(): void;
  dispose(): void;
};

/** The save loop for one open draft; it reads the latest callbacks from `callbacks` at each call. */
export function createAutosave(
  store: EditorStore,
  layoutMapId: string,
  lockToken: RefObject<string | null>,
  callbacks: RefObject<AutosaveCallbacks>,
): Autosave {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let firstUnsavedAt: number | null = null;
  let attempt = 0;
  let inFlight: Promise<boolean> | null = null;
  let stopped = false;
  /** A document the server refused as invalid or too large: not sent again until it changes. */
  let refusedDoc: MapDoc | null = null;

  const clearTimer = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  /** True when saving does not retry this document. */
  const refuse = (error: unknown, doc: MapDoc) => {
    const outcome = callbacks.current.onRefused(error);
    if (outcome === "retry") return false;
    if (outcome === "stop") stopped = true;
    else refusedDoc = doc;
    store.getState().setSaveRetry(null);
    return true;
  };

  const attemptSave = async (sent: MapDoc, baseRevision: number, token: string): Promise<boolean> => {
    try {
      const { revision } = await callbacks.current.save(sent, baseRevision, token);
      store.getState().markSaved(revision, sent);
      attempt = 0;
      const latest = store.getState();
      if (latest.doc === sent) {
        firstUnsavedAt = null;
        await clearBackup(layoutMapId);
      } else {
        // Changes made while the save ran build on the new revision; the next round takes them.
        await writeBackup(layoutMapId, { baseRevision: revision, doc: latest.doc, savedAt: Date.now() });
        schedule();
      }
      return true;
    } catch (error) {
      store.getState().markSaveFailed();
      if (refuse(error, sent)) return false;
      attempt += 1;
      const delay = Math.min(RETRY_FIRST_MS * 2 ** (attempt - 1), RETRY_MAX_MS);
      store.getState().setSaveRetry(Date.now() + delay);
      clearTimer();
      timer = setTimeout(() => void saveNow(), delay);
      return false;
    }
  };

  const saveNow = async (): Promise<boolean> => {
    clearTimer();
    if (inFlight) {
      await inFlight;
      return saveNow();
    }
    const state = store.getState();
    const token = lockToken.current;
    if (stopped || state.readOnly || !token) return false;
    if (state.doc === state.savedDoc) return true;
    if (docTooLarge(state.doc)) {
      refuse(new DocTooLargeError(), state.doc);
      return false;
    }
    state.markSaving();
    inFlight = attemptSave(state.doc, state.revision, token);
    try {
      return await inFlight;
    } finally {
      inFlight = null;
    }
  };

  const schedule = () => {
    // A retry already due saves the latest document; a refused document waits for the next change.
    if (stopped || store.getState().saveRetryAt !== null || store.getState().doc === refusedDoc) return;
    const now = Date.now();
    firstUnsavedAt ??= now;
    const wait = Math.max(0, Math.min(AUTOSAVE_DEBOUNCE_MS, firstUnsavedAt + AUTOSAVE_MAX_WAIT_MS - now));
    clearTimer();
    timer = setTimeout(() => void saveNow(), wait);
  };

  const checkLock = async () => {
    const token = lockToken.current;
    if (!token || store.getState().readOnly) return false;
    try {
      await callbacks.current.heartbeat(token);
      return true;
    } catch (error) {
      if (callbacks.current.onRefused(error) === "stop") stopped = true;
      return false;
    }
  };

  return {
    saveNow,
    schedule,
    checkLock,
    resume: () => {
      stopped = false;
      refusedDoc = null;
      attempt = 0;
      firstUnsavedAt = null;
    },
    beat: () => void checkLock(),
    dispose: clearTimer,
  };
}

/**
 * Autosave for the open draft (AC-16, AC-17): every change is kept in this browser and saved on the
 * debounce, and the heartbeat runs every 30 seconds while this tab holds the lock.
 */
export function useAutosave(
  store: EditorStore,
  layoutMapId: string,
  lockToken: RefObject<string | null>,
  latest: AutosaveCallbacks,
): Autosave {
  const callbacks = useRef(latest);
  useEffect(() => {
    callbacks.current = latest;
  });
  // Created once; it reads both refs only from its timers and handlers, never while rendering.
  // eslint-disable-next-line react-hooks/refs -- the compiler cannot see that, so it skips this hook
  const [autosave] = useState(() => createAutosave(store, layoutMapId, lockToken, callbacks));

  useEffect(() => {
    let backupTimer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = store.subscribe((state, previous) => {
      if (state.doc === previous.doc || state.readOnly || state.doc === state.savedDoc) return;
      if (backupTimer) clearTimeout(backupTimer);
      backupTimer = setTimeout(() => {
        const now = store.getState();
        if (now.doc !== now.savedDoc)
          void writeBackup(layoutMapId, { baseRevision: now.revision, doc: now.doc, savedAt: Date.now() });
      }, BACKUP_DEBOUNCE_MS);
      autosave.schedule();
    });
    const beat = setInterval(() => autosave.beat(), LOCK_HEARTBEAT_MS);
    return () => {
      unsubscribe();
      clearInterval(beat);
      if (backupTimer) clearTimeout(backupTimer);
      autosave.dispose();
    };
  }, [store, layoutMapId, autosave]);

  return autosave;
}

/** A document over 2 MB, refused before it is sent (the server would answer `doc_too_large`). */
export class DocTooLargeError extends Error {
  constructor() {
    super("The draft is over 2 MB");
    this.name = "DocTooLargeError";
  }
}
