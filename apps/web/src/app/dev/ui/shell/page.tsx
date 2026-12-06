import { ROLES, type Role } from "@site-saathi/api/access/policy";

import { ShellDemo } from "./shell-demo";

/** The app shell with a sample nav, framed by the gallery at each width. `?role=` hides what that role may not see. */
export default async function ShellPreviewPage({ searchParams }: { searchParams: Promise<{ role?: string }> }) {
  const { role } = await searchParams;
  const known = ROLES.find((candidate) => candidate === role) ?? null;
  return <ShellDemo role={known as Role | null} />;
}
