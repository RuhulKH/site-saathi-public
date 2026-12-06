import { varlockNextConfigPlugin } from "@varlock/nextjs-integration/plugin";
import createNextIntlPlugin from "next-intl/plugin";

const withVarlock = varlockNextConfigPlugin();
const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  typedRoutes: true,
  reactCompiler: true,
  output: "standalone",
  // Spec 0018, AC-5: the launch page and its card (`revalidate = 60`, the only routes that revalidate) are cached for
  // up to 60 seconds. With Next's default of a year, the first visit after a quiet minute got the old copy however old
  // it was; past 60 seconds the visit now waits for a fresh render. If that render fails (the API is down), that visit
  // gets the route's error page and Next keeps the old copy for the visits after it.
  expireTime: 60,
};

export default withVarlock(withNextIntl(nextConfig));
