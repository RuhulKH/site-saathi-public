"use client";

import { Toaster } from "@site-saathi/ui/components/sonner";
import { QueryClientProvider } from "@tanstack/react-query";
import { ReactQueryDevtools } from "@tanstack/react-query-devtools";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { getQueryClient, makeTRPCClient, TRPCProvider } from "@/utils/trpc";

export function Providers({ children }: { children: React.ReactNode }) {
  const t = useTranslations("common");
  const queryClient = getQueryClient({ loadFailed: t("loadFailed"), retry: t("retry") });
  const [trpcClient] = useState(makeTRPCClient);

  return (
    <>
      <QueryClientProvider client={queryClient}>
        <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
          {children}
        </TRPCProvider>
        {/* Top left keeps the development button off the phone bottom bar. */}
        <ReactQueryDevtools buttonPosition="top-left" />
      </QueryClientProvider>
      <Toaster closeLabel={t("close")} containerLabel={t("notifications")} />
    </>
  );
}
