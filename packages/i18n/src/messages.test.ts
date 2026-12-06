import { createTranslator, type IntlError } from "use-intl";
import { describe, expect, it } from "vitest";

import { defaultLocale, formats, locales, timeZone } from "./config";
import { getMessages } from "./messages";

type Tree = { [key: string]: string | Tree };

/** Every message as `[dotted key, text]`. */
function leaves(tree: Tree, prefix = ""): [string, string][] {
  return Object.entries(tree).flatMap(([key, value]) =>
    typeof value === "string" ? [[`${prefix}${key}`, value] as [string, string]] : leaves(value, `${prefix}${key}.`),
  );
}

const messages = getMessages(defaultLocale);
const all = leaves(messages as unknown as Tree);

describe("getMessages", () => {
  it("serves English (India) as the only locale in v1", () => {
    expect(locales).toEqual(["en-IN"]);
    expect(defaultLocale).toBe("en-IN");
  });

  it("returns one namespace per message file", () => {
    expect(Object.keys(messages).sort()).toEqual(
      [
        "access",
        "allocations",
        "audit",
        "auth",
        "booking",
        "common",
        "counter",
        "dashboard",
        "dev",
        "dues",
        "holds",
        "kyc",
        "launch",
        "map",
        "mapEditor",
        "money",
        "nav",
        "plans",
        "plots",
        "prices",
        "receipt",
        "requests",
        "schedule",
        "siteProfile",
        "sites",
        "status",
      ].sort(),
    );
  });

  // covers: AC-5
  it("has no empty message, so no label renders blank", () => {
    const empty = all.filter(([, text]) => text.trim() === "").map(([key]) => key);
    expect(empty).toEqual([]);
  });

  // covers: AC-5
  it("formats every message without an ICU error when given its arguments", () => {
    const errors: string[] = [];
    const t = createTranslator({
      locale: defaultLocale,
      timeZone,
      formats,
      messages,
      onError: (error: IntlError) => errors.push(error.message),
    }) as unknown as {
      markup: (key: string, values: Record<string, unknown>) => string;
    };

    for (const [key, text] of all) {
      const values: Record<string, unknown> = {};
      for (const [, name] of text.matchAll(/\{\s*(\w+)/g)) {
        values[name!] = 1;
      }
      for (const [, tag] of text.matchAll(/<(\w+)>/g)) {
        values[tag!] = (chunks: string) => chunks;
      }
      t.markup(key, values);
    }

    expect(errors).toEqual([]);
  });

  it("pluralizes counts with ICU rules", () => {
    const t = createTranslator({ locale: defaultLocale, messages, namespace: "status" });
    expect(t("legendCount", { count: 1 })).toBe("1 plot");
    expect(t("legendCount", { count: 12 })).toBe("12 plots");
  });
});
