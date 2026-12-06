import { defaultLocale, formats, timeZone } from "@site-saathi/i18n/config";
import { getMessages } from "@site-saathi/i18n/messages";
import { render, type RenderOptions } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactElement, ReactNode } from "react";

/** The real `en-IN` messages, so tests assert the copy users see. */
export const messages = getMessages(defaultLocale);

function IntlProvider({ children }: { children: ReactNode }) {
  return (
    <NextIntlClientProvider locale={defaultLocale} timeZone={timeZone} formats={formats} messages={messages}>
      {children}
    </NextIntlClientProvider>
  );
}

/** Renders inside next-intl with the app's locale, time zone, and messages. */
export function renderWithIntl(ui: ReactElement, options?: Omit<RenderOptions, "wrapper">) {
  return render(ui, { wrapper: IntlProvider, ...options });
}
