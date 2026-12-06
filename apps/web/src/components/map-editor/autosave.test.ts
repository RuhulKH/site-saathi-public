import { EMPTY_DOC } from "@site-saathi/api/modules/maps/doc";
import { rectangle } from "@site-saathi/api/modules/maps/geometry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createAutosave, type AutosaveCallbacks } from "./autosave";
import { createEditorStore } from "./store";

// Spec 0007, AC-17: when autosave sends the draft, how it retries, and when it stops. IndexedDB is not
// in jsdom, so the backup calls resolve to nothing here; the browser pass covers restore.

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup(save: AutosaveCallbacks["save"], onRefused: AutosaveCallbacks["onRefused"] = () => "retry") {
  const store = createEditorStore({
    doc: EMPTY_DOC,
    canvas: { width: 1000, height: 1000 },
    revision: 0,
    readOnly: false,
  });
  const callbacks = { current: { save, heartbeat: vi.fn(async () => ({ ok: true })), onRefused } };
  const autosave = createAutosave(store, "map-1", { current: "token-1" }, callbacks);
  store.subscribe((state, previous) => {
    if (state.doc !== previous.doc) autosave.schedule();
  });
  const draw = (x: number) => store.getState().addShape(rectangle([x, 0], [x + 10, 10]));
  return { store, autosave, draw };
}

describe("autosave (AC-17)", () => {
  it("saves 2 seconds after the last change, with the revision it builds on", async () => {
    const save = vi.fn(async () => ({ revision: 1 }));
    const { store, draw } = setup(save);
    draw(0);
    await vi.advanceTimersByTimeAsync(1900);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);

    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(store.getState().doc, 0, "token-1");
    expect(store.getState()).toMatchObject({ revision: 1, saving: false });
    expect(store.getState().savedDoc).toBe(store.getState().doc);
  });

  it("saves at least every 10 seconds while changes keep coming", async () => {
    const save = vi.fn(async () => ({ revision: 1 }));
    const { draw } = setup(save);
    for (let second = 0; second < 10; second += 1) {
      draw(second * 20);
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("retries a failed save after 2, 4, then 8 seconds, and clears the retry once it goes through", async () => {
    const save = vi
      .fn<AutosaveCallbacks["save"]>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockRejectedValueOnce(new Error("offline"))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue({ revision: 1 });
    const { store, draw } = setup(save);
    draw(0);
    await vi.advanceTimersByTimeAsync(2000);
    expect(save).toHaveBeenCalledTimes(1);
    expect(store.getState().saveRetryAt).not.toBeNull();

    await vi.advanceTimersByTimeAsync(2000);
    expect(save).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(3999);
    expect(save).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(8000);

    expect(save).toHaveBeenCalledTimes(4);
    expect(store.getState()).toMatchObject({ saveRetryAt: null, revision: 1 });
  });

  it("stops after a refusal that ends editing, until resumed", async () => {
    const save = vi.fn<AutosaveCallbacks["save"]>().mockRejectedValue(new Error("lock_lost"));
    const { autosave, draw } = setup(save, () => "stop");
    draw(0);
    await vi.advanceTimersByTimeAsync(2000);
    draw(20);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(save).toHaveBeenCalledTimes(1);

    save.mockResolvedValue({ revision: 1 });
    autosave.resume();
    expect(await autosave.saveNow()).toBe(true);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("does not send a refused document again until it changes", async () => {
    const save = vi
      .fn<AutosaveCallbacks["save"]>()
      .mockRejectedValueOnce(new Error("invalid_doc"))
      .mockResolvedValue({ revision: 1 });
    const { store, draw } = setup(save, () => "pause");
    draw(0);
    await vi.advanceTimersByTimeAsync(2000);
    store.getState().select([]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(save).toHaveBeenCalledTimes(1);

    draw(20);
    await vi.advanceTimersByTimeAsync(2000);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("saves now on request, and answers true when nothing is unsaved", async () => {
    const save = vi.fn(async () => ({ revision: 1 }));
    const { autosave, draw } = setup(save);
    expect(await autosave.saveNow()).toBe(true);
    expect(save).not.toHaveBeenCalled();
    draw(0);
    expect(await autosave.saveNow()).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
  });
});
