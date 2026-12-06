import { defaultLocale, formats, timeZone } from "@site-saathi/i18n/config";
import { getMessages } from "@site-saathi/i18n/messages";
import { getRequestConfig } from "next-intl/server";

// next-intl without i18n routing (spec 0002): one constant locale, no locale in any URL. A stored
// preference replaces the constant when a second language lands (#14 or #3).
export default getRequestConfig(async () => ({
  locale: defaultLocale,
  timeZone,
  formats,
  messages: getMessages(defaultLocale),
}));
