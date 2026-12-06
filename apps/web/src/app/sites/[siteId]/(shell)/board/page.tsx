import type { Route } from "next";
import { permanentRedirect } from "next/navigation";

import { siteHref } from "@/components/shell/nav-config";

/** The status board became Plots (spec 0009, AC-1): old links land there with their query string. */
export default async function BoardPage({
  params,
  searchParams,
}: {
  params: Promise<{ siteId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ siteId }, query] = await Promise.all([params, searchParams]);
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    for (const each of Array.isArray(value) ? value : value === undefined ? [] : [value]) search.append(key, each);
  }
  const suffix = search.size > 0 ? `?${search.toString()}` : "";
  permanentRedirect(`${siteHref(siteId, "plots")}${suffix}` as Route);
}
