import type { ReactElement } from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { loadDocumentAssets } from "./assets";
import type { GotenbergClient } from "./gotenberg";
import { SampleReceipt, type SampleReceiptProps } from "./templates/sample-receipt";

export function renderDocumentHtml(element: ReactElement) {
  return `<!doctype html>${renderToStaticMarkup(element)}`;
}

/** Renders a React template to a PDF stream through Gotenberg. */
export async function renderPdf(gotenberg: GotenbergClient, element: ReactElement) {
  const html = renderDocumentHtml(element);
  const assets = await loadDocumentAssets();
  return gotenberg.htmlToPdf({ html, assets });
}

export function sampleReceipt(props: SampleReceiptProps) {
  return createElement(SampleReceipt, props);
}
