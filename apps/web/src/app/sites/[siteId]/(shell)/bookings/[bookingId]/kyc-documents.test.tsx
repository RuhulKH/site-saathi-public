import { toast } from "@site-saathi/ui/components/sonner";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { shrinkImage } from "@/lib/kyc-image";
import { KycUploadError, uploadKycDocument } from "@/lib/kyc-upload";
import { IDS } from "@/test/bookings";
import { fakeApi, renderWithApi, type Handler } from "@/test/trpc";

import { KycSection, type BookingKyc, type PersonKyc } from "./kyc-section";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@site-saathi/ui/components/sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));
vi.mock("@/lib/kyc-image", () => ({ shrinkImage: vi.fn(async () => new Blob(["small"], { type: "image/jpeg" })) }));
vi.mock("@/lib/kyc-upload", async (original) => ({
  ...(await original<typeof import("@/lib/kyc-upload")>()),
  uploadKycDocument: vi.fn(),
}));

const FRONT = "01a17293-46c8-7292-99f1-495712c09911";
const FORM60 = "01a17293-46c8-7292-99f1-495712c09912";
const UPLOADED_AT = new Date("2026-11-30T06:30:00Z");

/** The consent notice the sheet shows first while a person has no consent (AC-8). */
const NOTICE = {
  version: "1",
  builderName: "Sample Builder",
  contact: { name: "Priya Shah", mobile: "9812345678", email: "privacy@builder.example" },
};

function person(overrides: Partial<PersonKyc> = {}): PersonKyc {
  return {
    recordId: "01a17293-46c8-7292-99f1-495712c09901",
    version: 3,
    occupation: null,
    aadhaar: { masked: "XXXX XXXX 0124" },
    pan: null,
    noPanForm60: false,
    address: "12 MG Road",
    documents: { aadhaar_front: null, aadhaar_back: null, pan: null, form60: null, photo: null },
    consent: null,
    lastWithdrawal: null,
    verified: null,
    status: "incomplete",
    missing: [],
    ...overrides,
  };
}

function render(buyer: PersonKyc, { canViewDocuments = false, handlers = {} as Record<string, Handler> } = {}) {
  const kyc: BookingKyc = { status: buyer.status, buyer, coApplicant: null, nominees: [], partiesVersion: 0 };
  const api = fakeApi({ "kyc.forBooking": () => kyc, "kyc.notice": () => NOTICE, ...handlers });
  renderWithApi(
    <KycSection siteId={IDS.site} bookingId={IDS.booking} canEdit canViewDocuments={canViewDocuments} />,
    api.link,
  );
  return api;
}

const photosList = async () => {
  const heading = await screen.findByRole("heading", { name: "Photos" });
  return heading.parentElement as HTMLElement;
};

beforeEach(() => {
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => "blob:preview"), revokeObjectURL: vi.fn() }));
});

afterEach(() => {
  vi.mocked(uploadKycDocument).mockReset();
  vi.mocked(toast.success).mockReset();
});

describe("the photo slots on a person's card (spec 0017, AC-5, AC-6)", () => {
  it("lists the Aadhaar and person slots, and the PAN slot only once a PAN is saved", async () => {
    render(person());
    const list = await photosList();
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.firstChild?.firstChild?.textContent),
    ).toEqual(["Aadhaar front", "Aadhaar back", "Photo of the person"]);
  });

  it("shows upload dates to staff with no Open, and Open to those who may see the photo", async () => {
    const withFront = person({
      documents: {
        aadhaar_front: { fileId: null, mime: null, uploadedAt: UPLOADED_AT },
        aadhaar_back: null,
        pan: null,
        form60: null,
        photo: null,
      },
    });
    render(withFront);
    const list = await photosList();
    expect(within(list).getByText("Uploaded 30 Nov 2026")).toBeTruthy();
    expect(within(list).getAllByText("Not uploaded")).toHaveLength(2);
    expect(within(list).queryByRole("button", { name: /Open/ })).toBeNull();
  });

  it("opens an image in a dialog that says the opening is recorded, and a PDF in a new tab", async () => {
    const user = userEvent.setup();
    render(
      person({
        pan: null,
        noPanForm60: true,
        documents: {
          aadhaar_front: { fileId: FRONT, mime: "image/jpeg", uploadedAt: UPLOADED_AT },
          aadhaar_back: null,
          pan: null,
          form60: { fileId: FORM60, mime: "application/pdf", uploadedAt: UPLOADED_AT },
          photo: null,
        },
      }),
      { canViewDocuments: true },
    );
    const list = await photosList();
    const pdf = within(list).getByRole("link", { name: "Open PDF in a new tab Signed Form 60" });
    expect(pdf.getAttribute("href")).toBe(`/files/${FORM60}`);
    expect(pdf.getAttribute("target")).toBe("_blank");
    expect(within(list).getByText("Opening a KYC document is recorded.")).toBeTruthy();

    await user.click(within(list).getByRole("button", { name: "Open Aadhaar front" }));
    const dialog = await screen.findByRole("dialog", { name: "Aadhaar front" });
    expect(within(dialog).getByText("Opening a KYC document is recorded.")).toBeTruthy();
    expect(within(dialog).getByRole("img", { name: "Aadhaar front of this person" }).getAttribute("src")).toBe(
      `/files/${FRONT}`,
    );
  });
});

describe("Viewed by (spec 0017, AC-7)", () => {
  it("loads the views only when opened, names a platform admin, and loads more", async () => {
    const user = userEvent.setup();
    const view = (n: number, superAdmin = false) => ({
      at: new Date(`2026-11-30T0${n}:00:00Z`),
      viewer: { id: `user-${n}`, name: `Admin ${n}`, superAdmin },
      documentType: "aadhaar_front",
    });
    const api = render(person(), {
      canViewDocuments: true,
      handlers: {
        "kyc.viewLog": ((input: { cursor?: bigint }) =>
          input.cursor
            ? { views: [view(1)], nextCursor: null }
            : { views: [view(3, true), view(2)], nextCursor: 5n }) as Handler,
      },
    });
    const toggle = await screen.findByRole("button", { name: "Viewed by" });
    expect(api.inputsOf("kyc.viewLog")).toEqual([]);
    await user.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(await screen.findByText("Admin 3")).toBeTruthy();
    expect(screen.getByText("Platform admin")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Load more" }));
    expect(await screen.findByText("Admin 1")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("is not offered to staff", async () => {
    render(person());
    await photosList();
    expect(screen.queryByRole("button", { name: "Viewed by" })).toBeNull();
  });
});

describe("uploading in the person sheet (spec 0017, AC-5, AC-14)", () => {
  async function openSheet() {
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit details of the buyer" }));
    return { user, sheet: await screen.findByRole("dialog", { name: "Buyer KYC" }) };
  }

  const fileInputOf = (sheet: HTMLElement, accept: string) =>
    [...sheet.querySelectorAll<HTMLInputElement>('input[type="file"]')].find((input) => input.accept === accept)!;

  it("shows a photo before upload, shrinks it, uploads it, and sends the returned version with the next save", async () => {
    vi.mocked(uploadKycDocument).mockResolvedValue({
      documentId: "doc-1",
      fileId: FRONT,
      uploadedAt: UPLOADED_AT.toISOString(),
      version: 4,
    });
    const api = render(person(), { handlers: { "kyc.savePerson": () => ({ outcome: "stale" }) } });
    const { user, sheet } = await openSheet();
    expect(within(sheet).queryByText("PAN card")).toBeNull();
    expect(within(sheet).getByText("Save the PAN first, then add the PAN card photo.")).toBeTruthy();

    const camera = fileInputOf(sheet, "image/*");
    expect(camera.getAttribute("capture")).toBe("environment");
    const photo = new File(["raw"], "IMG_0001.jpg", { type: "image/jpeg" });
    await user.upload(camera, photo);
    expect(within(sheet).getByRole("img", { name: "The photo just taken, before upload" })).toBeTruthy();
    expect(uploadKycDocument).not.toHaveBeenCalled();
    await user.click(within(sheet).getAllByRole("button", { name: "Use this photo" })[0]!);

    await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith("Aadhaar front uploaded"));
    expect(shrinkImage).toHaveBeenCalledWith(photo);
    expect(uploadKycDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        siteId: IDS.site,
        type: "aadhaar_front",
        target: { bookingId: IDS.booking, person: "buyer" },
        fileName: "aadhaar_front.jpg",
      }),
    );

    const occupation = within(sheet).getByRole("textbox", { name: "Occupation" });
    await user.type(occupation, "Farmer");
    await user.click(within(sheet).getByRole("button", { name: "Save" }));
    await vi.waitFor(() => expect(api.inputsOf("kyc.savePerson")).toHaveLength(1));
    expect(api.inputsOf("kyc.savePerson")[0]).toMatchObject({ expectedVersion: 4 });
  });

  it("uploads a PDF as chosen, without a preview", async () => {
    vi.mocked(uploadKycDocument).mockResolvedValue({
      documentId: "doc-2",
      fileId: FORM60,
      uploadedAt: UPLOADED_AT.toISOString(),
      version: 4,
    });
    render(person());
    const { user, sheet } = await openSheet();
    const pdf = new File(["%PDF-1.4"], "card.pdf", { type: "application/pdf" });
    await user.upload(fileInputOf(sheet, "image/jpeg,image/png,image/webp,application/pdf"), pdf);
    await vi.waitFor(() => expect(uploadKycDocument).toHaveBeenCalledTimes(1));
    expect(vi.mocked(uploadKycDocument).mock.calls[0]![0]).toMatchObject({ file: pdf, fileName: "aadhaar_front.pdf" });
  });

  it("keeps the slot as it was when the server is busy, and Retry sends the same photo again", async () => {
    vi.mocked(uploadKycDocument)
      .mockRejectedValueOnce(new KycUploadError("busy"))
      .mockResolvedValueOnce({ documentId: "doc-3", fileId: FRONT, uploadedAt: UPLOADED_AT.toISOString(), version: 4 });
    render(person());
    const { user, sheet } = await openSheet();
    await user.upload(fileInputOf(sheet, "image/*"), new File(["raw"], "a.jpg", { type: "image/jpeg" }));
    await user.click(within(sheet).getByRole("button", { name: "Use this photo" }));

    const alert = await within(sheet).findByRole("alert");
    expect(alert.textContent).toContain("The server is busy with other uploads. Retry in a moment.");
    await user.click(within(alert).getByRole("button", { name: "Retry" }));
    await vi.waitFor(() => expect(uploadKycDocument).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(toast.success).toHaveBeenCalled());
  });

  it("explains a refusal that Retry cannot fix, with no Retry", async () => {
    vi.mocked(uploadKycDocument).mockRejectedValueOnce(new KycUploadError("unsupported_type"));
    render(person());
    const { user, sheet } = await openSheet();
    await user.upload(
      fileInputOf(sheet, "image/jpeg,image/png,image/webp,application/pdf"),
      new File(["%PDF"], "x.pdf", { type: "application/pdf" }),
    );
    const alert = await within(sheet).findByRole("alert");
    expect(alert.textContent).toContain("Only JPEG, PNG, WebP photos and PDF files can be uploaded.");
    expect(within(alert).queryByRole("button", { name: "Retry" })).toBeNull();
  });
});
