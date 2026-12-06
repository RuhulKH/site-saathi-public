import type { formats, Locale } from "./config";
import type { Messages } from "./messages";

// Typed keys (spec 0002, AC-5): a missing or misspelled message key fails `check-types`.
// next-intl re-exports this interface from use-intl, so one augmentation covers the web app
// (next-intl) and the worker (use-intl).
declare module "use-intl" {
  interface AppConfig {
    Locale: Locale;
    Messages: Messages;
    Formats: typeof formats;
  }
}
