import { StatusFrame } from "@/components/shell/status-frame";

/** Screens before a site is chosen: the site picker and "no access yet". */
export default function AccessLayout({ children }: { children: React.ReactNode }) {
  return <StatusFrame>{children}</StatusFrame>;
}
