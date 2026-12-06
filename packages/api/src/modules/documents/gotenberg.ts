import type { DocumentAsset } from "./assets";

export type GotenbergConfig = {
  GOTENBERG_URL: string;
};

const A4 = { width: "8.27", height: "11.69" };

export function createGotenbergClient(env: GotenbergConfig) {
  return {
    /** Posts the HTML, CSS, and font files to Gotenberg's Chromium HTML route and returns the PDF stream. */
    async htmlToPdf(input: { html: string; assets: DocumentAsset[]; signal?: AbortSignal }) {
      const form = new FormData();
      form.append("files", new Blob([input.html], { type: "text/html" }), "index.html");
      for (const asset of input.assets) {
        form.append("files", new Blob([asset.data], { type: asset.type }), asset.name);
      }
      form.append("paperWidth", A4.width);
      form.append("paperHeight", A4.height);
      form.append("printBackground", "true");
      form.append("waitForExpression", "document.fonts.status === 'loaded'");

      const response = await fetch(new URL("/forms/chromium/convert/html", env.GOTENBERG_URL), {
        method: "POST",
        body: form,
        signal: input.signal ?? AbortSignal.timeout(60_000),
      });
      if (!response.ok || !response.body) {
        const detail = (await response.text().catch(() => "")).slice(0, 500);
        throw new Error(`Gotenberg responded ${response.status}: ${detail}`);
      }
      return response.body;
    },
  };
}

export type GotenbergClient = ReturnType<typeof createGotenbergClient>;
