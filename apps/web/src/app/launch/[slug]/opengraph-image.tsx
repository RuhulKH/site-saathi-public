import { SITE_SLUG_PATTERN } from "@site-saathi/api/modules/sites/rules";
import { formatDateTime } from "@site-saathi/i18n/format";
import { getMessages } from "@site-saathi/i18n/messages";
import { createTranslator } from "next-intl";
import { ImageResponse } from "next/og";
import { notFound } from "next/navigation";

import { PAGE_STATE_KEYS } from "@/i18n/launch-keys";
import { STATE_MESSAGE_KEYS } from "@/i18n/site-profile-keys";
import { getPublicLaunch } from "@/lib/public-api";

// Spec 0018, AC-6: the link preview WhatsApp shows, drawn from the page's own data and cached like it.
export const runtime = "nodejs";
// Cached like the page: the image reads no request data, and its tRPC fetch is not cached on its own.
export const dynamic = "force-static";
export const revalidate = 60;
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const messages = getMessages("en-IN");
const t = createTranslator({ locale: "en-IN", messages, namespace: "launch.public" });
const tl = createTranslator({ locale: "en-IN", messages, namespace: "launch" });
const common = createTranslator({ locale: "en-IN", messages, namespace: "common" });
const profile = createTranslator({ locale: "en-IN", messages, namespace: "siteProfile" });

export const alt = t("launchLabel");

/**
 * Spec 0002's tokens (`packages/ui/src/styles/globals.css`): Satori cannot read CSS variables, so the card names their
 * values here. Navy `--primary`, `--sidebar-foreground` on navy, `--heading`, `--muted-foreground`, `--background`.
 */
const COLORS = {
  navy: "#1e3a8a",
  onNavy: "#dbeafe",
  white: "#ffffff",
  heading: "#0f172a",
  muted: "#607086",
  page: "#f8fafc",
} as const;

/** A string cut to `max` characters with an ellipsis (Satori has no text overflow). */
const cut = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`);

/**
 * The 1200 × 630 card (AC-6): the site's name, its place, and the launch date and time, or the state notice when
 * there is no launch ahead. Every element is a flex box with explicit sizes, as Satori needs.
 */
export default async function Image({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!SITE_SLUG_PATTERN.test(slug)) notFound();
  const page = await getPublicLaunch(slug);
  if (!page) notFound();
  const { locality, district, state } = page.site.location;
  const stateName =
    state && state in STATE_MESSAGE_KEYS
      ? profile(STATE_MESSAGE_KEYS[state as keyof typeof STATE_MESSAGE_KEYS])
      : state;
  const place = [locality, district, stateName].filter(Boolean).join(", ");
  const ahead =
    page.launch && (page.state === "open" || page.state === "office_only" || page.state === "online_closed");
  const headline = ahead && page.launch ? formatDateTime(page.launch.startsAt) : tl(PAGE_STATE_KEYS[page.state]);

  return new ImageResponse(
    <div
      style={{
        width: size.width,
        height: size.height,
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        backgroundColor: COLORS.navy,
        padding: 64,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <div style={{ display: "flex", fontSize: 36, fontWeight: 700, color: COLORS.white }}>{common("appName")}</div>
        <div
          style={{
            display: "flex",
            fontSize: 28,
            color: COLORS.navy,
            backgroundColor: COLORS.onNavy,
            borderRadius: 999,
            padding: "8px 24px",
          }}
        >
          {t("launchLabel")}
        </div>
      </div>
      <div style={{ display: "flex", flexDirection: "column" }}>
        <div style={{ display: "flex", fontSize: 76, fontWeight: 700, color: COLORS.white, lineHeight: 1.1 }}>
          {cut(page.site.name, 40)}
        </div>
        {place ? (
          <div style={{ display: "flex", fontSize: 36, color: COLORS.onNavy, marginTop: 16 }}>{cut(place, 60)}</div>
        ) : null}
      </div>
      <div
        style={{
          display: "flex",
          alignSelf: "flex-start",
          fontSize: 44,
          fontWeight: 700,
          color: COLORS.heading,
          backgroundColor: COLORS.page,
          borderRadius: 24,
          padding: "20px 36px",
        }}
      >
        {cut(headline, 48)}
      </div>
    </div>,
    { ...size },
  );
}
