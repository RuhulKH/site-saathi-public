import { isValidElement, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import DevLayout from "./layout";

vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    // The real notFound() throws to stop rendering.
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

vi.mock("next-intl/server", () => ({
  getMessages: vi.fn(async () => ({ dev: { gallery: { title: "UI foundation gallery" } } })),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("DevLayout", () => {
  // covers: AC-8
  it("returns 404 for every /dev page in a production build", async () => {
    vi.stubEnv("NODE_ENV", "production");

    await expect(DevLayout({ children: <p>Gallery</p> })).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("renders the page with the dev messages during development", async () => {
    vi.stubEnv("NODE_ENV", "development");

    const element = (await DevLayout({ children: <p>Gallery</p> })) as ReactElement<{
      messages: unknown;
      children: ReactElement;
    }>;

    expect(isValidElement(element)).toBe(true);
    expect(element.props.messages).toEqual({ dev: { gallery: { title: "UI foundation gallery" } } });
    expect(element.props.children).toEqual(<p>Gallery</p>);
  });
});
