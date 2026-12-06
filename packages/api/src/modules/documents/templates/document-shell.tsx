/** @jsxImportSource react */
import type { ReactNode } from "react";

const BASE_CSS = `
  @page { size: A4; margin: 18mm 16mm; }
  html { font-family: "Noto Sans", "Noto Sans Devanagari", "Noto Sans Gujarati", sans-serif; font-size: 11pt; color: #111; }
  body { margin: 0; }
  h1 { font-size: 18pt; margin: 0 0 12pt; }
  table { border-collapse: collapse; width: 100%; }
  th, td { text-align: left; padding: 6pt 0; border-bottom: 0.5pt solid #ccc; }
  .muted { color: #555; font-size: 9pt; }
`;

/** Wraps every PDF template: fonts come from `fonts.css`, sent to Gotenberg next to `index.html`. */
export function DocumentShell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <title>{title}</title>
        <link rel="stylesheet" href="fonts.css" />
        <style dangerouslySetInnerHTML={{ __html: BASE_CSS }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
