import { EMPTY_DOC } from "@site-saathi/api/modules/maps/doc";
import { rectangle } from "@site-saathi/api/modules/maps/geometry";
import { screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithIntl } from "@/test/intl";
import { FakeEventSource, fakeApi, renderWithApi, type Handler } from "@/test/trpc";

import { createEditorStore, type EditorStore } from "./store";
import { useDraftSession, useRefusalText } from "./use-draft-session";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

// Spec 0007, AC-16 and AC-18: while the editor is open, this tab keeps its lock token in sessionStorage.
// Leaving frees the lock on the server, so the stored token must go too: the map page's Discard reads it
// first, and a dead token made its first confirm fail with "Someone else is editing this draft".

const SITE = "01a20000-0000-7000-8000-000000000001";
const MAP = "01a20000-0000-7000-8000-000000000002";
const KEY = `map-lock:${MAP}`;

function Session({ store }: { store: EditorStore }) {
  useDraftSession({ siteId: SITE, layoutMapId: MAP, store });
  return null;
}

/** Opens the session against a fake API; `calls` lists saves and unlocks in the order the server got them. */
function setup(lock: Handler = () => ({ lockToken: "token-1" })) {
  const calls: string[] = [];
  const api = fakeApi({
    "maps.lock": lock,
    "maps.saveDraft": (input: { baseRevision: number }) => {
      calls.push("save");
      return { revision: input.baseRevision + 1 };
    },
    "maps.unlock": () => {
      calls.push("unlock");
      return { ok: true };
    },
    "maps.heartbeat": () => ({ ok: true }),
  });
  const store = createEditorStore({
    doc: EMPTY_DOC,
    canvas: { width: 1000, height: 800 },
    revision: 0,
    readOnly: true,
  });
  const view = renderWithApi(<Session store={store} />, api.link);
  return { api, store, calls, unmount: view.unmount };
}

const tokenStored = () => waitFor(() => expect(sessionStorage.getItem(KEY)).toBe("token-1"));

beforeEach(() => {
  sessionStorage.clear();
  FakeEventSource.instances = [];
  vi.stubGlobal("EventSource", FakeEventSource);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useDraftSession, the stored lock token (AC-16, AC-18)", () => {
  it("keeps the lock token in this tab's sessionStorage while the editor is open", async () => {
    setup();

    await tokenStored();
  });

  it("forgets the stored token the moment the editor closes, and frees the lock with that token", async () => {
    const { api, unmount } = setup();
    await tokenStored();

    unmount();

    expect(sessionStorage.getItem(KEY)).toBeNull();
    await waitFor(() =>
      expect(api.inputsOf("maps.unlock")).toEqual([{ siteId: SITE, layoutMapId: MAP, lockToken: "token-1" }]),
    );
  });

  it("still saves the last change with the token before it frees the lock", async () => {
    const { api, store, calls, unmount } = setup();
    await tokenStored();
    store.getState().addShape(rectangle([0, 0], [12, 40]));

    unmount();

    await waitFor(() => expect(calls).toEqual(["save", "unlock"]));
    expect(api.inputsOf("maps.saveDraft")).toMatchObject([{ lockToken: "token-1", baseRevision: 0 }]);
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it("leaves the stored token of another draft alone", async () => {
    sessionStorage.setItem("map-lock:another-draft", "token-9");
    const { unmount } = setup();
    await tokenStored();

    unmount();

    expect(sessionStorage.getItem("map-lock:another-draft")).toBe("token-9");
  });

  it("frees nothing and stores nothing when this tab never got the lock", async () => {
    const { api, unmount } = setup(() => {
      throw new Error("the lock call failed");
    });
    await waitFor(() => expect(api.inputsOf("maps.lock")).toHaveLength(1));

    unmount();

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.inputsOf("maps.unlock")).toEqual([]);
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });
});

describe("useRefusalText (spec 0012, AC-14)", () => {
  function Words() {
    const { text, readOnly } = useRefusalText()({ reason: "site_closed", detail: null });
    return <p data-read-only={readOnly}>{text}</p>;
  }

  it("ends editing when the site was closed, and says how to edit again", () => {
    renderWithIntl(<Words />);

    expect(
      screen.getByText(
        "This site was closed, so its map can no longer change. Reopen it from Site profile to edit again.",
      ),
    ).toHaveAttribute("data-read-only", "true");
  });
});
