import { NextIntlClientProvider } from "next-intl";
import { getMessages } from "next-intl/server";
import { notFound } from "next/navigation";

/**
 * Every page under `/dev` is development only: a production build returns 404 (spec 0002, AC-8).
 * These pages also get the `dev` message namespace, which the root layout leaves out.
 */
export default async function DevLayout({ children }: { children: React.ReactNode }) {
  if (process.env.NODE_ENV === "production") {
    notFound();
  }
  return <NextIntlClientProvider messages={await getMessages()}>{children}</NextIntlClientProvider>;
}
