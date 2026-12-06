import { getMessages } from "@site-saathi/i18n/messages";
import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";

import { authErrorKey } from "./auth-errors";

describe("authErrorKey", () => {
  // covers: AC-5
  it("maps a wrong email or password to the invalid credentials message", () => {
    expect(authErrorKey({ code: "INVALID_EMAIL_OR_PASSWORD", status: 401 })).toBe("errors.invalidCredentials");
  });

  it("maps both duplicate account codes to the same message", () => {
    expect(authErrorKey({ code: "USER_ALREADY_EXISTS" })).toBe("errors.userExists");
    expect(authErrorKey({ code: "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL" })).toBe("errors.userExists");
  });

  it("maps input errors the server catches", () => {
    expect(authErrorKey({ code: "INVALID_EMAIL" })).toBe("errors.emailInvalid");
    expect(authErrorKey({ code: "PASSWORD_TOO_SHORT" })).toBe("errors.passwordTooShort");
  });

  it("treats a rate limit as too many attempts, whatever the code", () => {
    expect(authErrorKey({ status: 429 })).toBe("errors.tooManyAttempts");
    expect(authErrorKey({ code: "INVALID_EMAIL_OR_PASSWORD", status: 429 })).toBe("errors.tooManyAttempts");
  });

  it("falls back to the generic message for an unknown or missing code", () => {
    expect(authErrorKey({ code: "INTERNAL_SERVER_ERROR", status: 500 })).toBe("errors.generic");
    expect(authErrorKey({})).toBe("errors.generic");
    expect(authErrorKey({ code: "" })).toBe("errors.generic");
  });

  it("falls back to the generic message for codes that match built in object keys", () => {
    expect(authErrorKey({ code: "toString" })).toBe("errors.generic");
    expect(authErrorKey({ code: "constructor" })).toBe("errors.generic");
  });

  // covers: AC-5
  it("only ever returns keys that exist in auth.json", () => {
    const t = createTranslator({ locale: "en-IN", messages: getMessages("en-IN"), namespace: "auth" });
    const codes = [
      { code: "INVALID_EMAIL_OR_PASSWORD" },
      { code: "USER_ALREADY_EXISTS" },
      { code: "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL" },
      { code: "INVALID_EMAIL" },
      { code: "PASSWORD_TOO_SHORT" },
      { status: 429 },
      {},
    ];

    for (const error of codes) {
      const key = authErrorKey(error);
      expect(t(key)).not.toBe(`auth.${key}`);
    }
  });
});
