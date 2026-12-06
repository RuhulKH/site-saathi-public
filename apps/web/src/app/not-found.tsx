import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { NotFoundView } from "@/components/access/access-views";
import { StatusFrame } from "@/components/shell/status-frame";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("access.notFound");
  return { title: t("metaTitle") };
}

/** Any unknown page, and a site that does not exist or was removed (AC-16, AC-20). */
export default function NotFound() {
  return (
    <StatusFrame>
      <NotFoundView />
    </StatusFrame>
  );
}
