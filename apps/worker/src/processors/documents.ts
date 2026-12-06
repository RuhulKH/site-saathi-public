import { renderPdf, sampleReceipt } from "@site-saathi/api/modules/documents/render";

import { DOCUMENT_JOBS, type SamplePdfData } from "../jobs";
import { files, gotenberg } from "../services";
import type { JobHandler } from "./run";

export const processDocuments: JobHandler = async (job, log, audit) => {
  switch (job.name) {
    case DOCUMENT_JOBS.samplePdf: {
      const { requestedAt } = job.data as SamplePdfData;
      const pdf = await renderPdf(
        gotenberg,
        sampleReceipt({
          receiptNumber: `SAMPLE-${job.id}`,
          customerName: "Sample Customer",
          amountPaise: 12_500_050n,
          issuedAt: new Date(requestedAt),
        }),
      );
      const file = await files.saveGenerated({
        kind: "document",
        ext: "pdf",
        mime: "application/pdf",
        source: pdf,
        audit,
      });
      log.set({ document: { fileId: file.id, size: file.size } });
      return { fileId: file.id };
    }
    default:
      throw new Error(`Unknown documents job: ${job.name}`);
  }
};
