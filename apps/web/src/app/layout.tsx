import type { Metadata } from "next";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";

import "../index.css";
import { Providers } from "@/components/providers";
import { inter as interLatin } from "@/fonts/inter-latin";
import { inter as interLatinExt } from "@/fonts/inter-latin-ext";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("common");
  return {
    title: { default: t("appName"), template: t("titleTemplate") },
    description: t("appDescription"),
  };
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const locale = await getLocale();
  // Client components get every namespace except the development pages' copy, which only
  // `/dev` loads (see `app/dev/layout.tsx`), so phones never download it.
  const { dev: _dev, ...messages } = await getMessages();

  return (
    <html lang={locale} className={`${interLatin.variable} ${interLatinExt.variable}`}>
      <body>
        <NextIntlClientProvider messages={messages}>
          <Providers>{children}</Providers>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
