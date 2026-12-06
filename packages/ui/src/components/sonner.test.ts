import { toast as sonnerToast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { toast } from "./sonner";

vi.mock("sonner", () => ({
  Toaster: () => null,
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), dismiss: vi.fn() }),
}));

beforeEach(() => {
  vi.clearAllMocks();
});

describe("toast", () => {
  it("keeps error toasts until they are dismissed", () => {
    toast.error("That email and password do not match.");

    expect(sonnerToast.error).toHaveBeenCalledWith("That email and password do not match.", {
      duration: Number.POSITIVE_INFINITY,
    });
  });

  it("still lets a caller choose an error toast's duration", () => {
    toast.error("Saved offline", { duration: 3000, id: "offline" });

    expect(sonnerToast.error).toHaveBeenCalledWith("Saved offline", { duration: 3000, id: "offline" });
  });

  it("leaves other toasts on the default five second timer", () => {
    toast.success("Signed in");
    toast("Plot 45 held");

    expect(sonnerToast.success).toHaveBeenCalledWith("Signed in");
    expect(sonnerToast).toHaveBeenCalledWith("Plot 45 held");
  });

  it("keeps sonner's other helpers", () => {
    toast.dismiss("offline");

    expect(sonnerToast.dismiss).toHaveBeenCalledWith("offline");
  });
});
