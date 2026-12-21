import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import JSZip from 'jszip';
import {
  GstInvoiceDocument,
  buildGstInvoiceDocumentData
} from '../components/GstInvoiceDocument';
import {
  PartyLedgerDocument,
  PARTY_LEDGER_PRINT_CSS,
  buildPartyLedgerComputation,
  type PartyLedgerComputation
} from '../components/PartyLedgerDocument';
import { renderElementToPdfArrayBuffer } from './invoicePdfDownload';
import { type InvoiceThemeConfig } from './invoiceTheme';
import { isRejectedRecord } from './helpers';

export const PDF_BATCH_SIZE = 5;

export interface MasterZipProgress {
  current: number;
  total: number;
  currentLabel: string;
  batchIndex?: number;
  batchCount?: number;
  batchSize?: number;
}

export function sanitizeZipName(raw: string): string {
  return raw
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/-+/g, '-')
    .replace(/^[-.\s]+|[-.\s]+$/g, '');
}

function makeUniquePdfFilename(baseName: string, usedNames: Set<string>): string {
  const safeBase = sanitizeZipName(baseName) || 'Document';
  let candidate = `${safeBase}.pdf`;
  let counter = 2;
  while (usedNames.has(candidate.toLowerCase())) {
    candidate = `${safeBase} (${counter}).pdf`;
    counter += 1;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

function waitAnimationFrames(count = 2): Promise<void> {
  return new Promise((resolve) => {
    let remaining = count;
    const step = () => {
      remaining -= 1;
      if (remaining <= 0) {
        resolve();
      } else {
        requestAnimationFrame(step);
      }
    };
    requestAnimationFrame(step);
  });
}

async function waitForBatchElements(
  slots: Array<{ slot: HTMLElement; fileName: string }>,
  maxFrames = 15
): Promise<HTMLElement[]> {
  if (typeof document !== 'undefined' && 'fonts' in document) {
    try {
      await document.fonts.ready;
    } catch {
      // Ignore font readiness failure
    }
  }

  for (let i = 0; i < maxFrames; i += 1) {
    await waitAnimationFrames(2);
    const elements = slots.map(
      ({ slot }) =>
        slot.querySelector('.exact-a4-page, .exact-ledger-page') as HTMLElement | null
    );
    if (elements.every((el) => el && el.offsetWidth > 0 && el.offsetHeight > 0)) {
      return elements as HTMLElement[];
    }
  }

  throw new Error('Could not render batch printable sheets off-screen');
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 2500);
}

interface BatchSlotItem<T> {
  payload: T;
  fileName: string;
}

async function renderBatchToZipFolder<T>(params: {
  items: BatchSlotItem<T>[];
  folder: JSZip;
  batchSize?: number;
  injectCss?: string;
  renderNode: (payload: T) => React.ReactNode;
  onProgress?: (progress: MasterZipProgress) => void;
}): Promise<void> {
  const {
    items,
    folder,
    batchSize = PDF_BATCH_SIZE,
    injectCss,
    renderNode,
    onProgress
  } = params;

  const total = items.length;
  const batchCount = Math.ceil(total / batchSize);
  let completedCount = 0;

  for (let batchStart = 0; batchStart < total; batchStart += batchSize) {
    const batchIdx = Math.floor(batchStart / batchSize) + 1;
    const chunk = items.slice(batchStart, batchStart + batchSize);

    const batchHost = document.createElement('div');
    batchHost.style.position = 'fixed';
    batchHost.style.left = '-12000px';
    batchHost.style.top = '0';
    batchHost.style.width = '210mm';
    batchHost.style.zIndex = '-1';
    batchHost.style.pointerEvents = 'none';
    batchHost.style.background = '#ffffff';

    if (injectCss) {
      const styleEl = document.createElement('style');
      styleEl.textContent = injectCss;
      batchHost.appendChild(styleEl);
    }

    document.body.appendChild(batchHost);

    const mountedSlots: Array<{
      root: Root;
      slot: HTMLElement;
      fileName: string;
    }> = [];

    try {
      for (const entry of chunk) {
        const slot = document.createElement('div');
        batchHost.appendChild(slot);
        const root = createRoot(slot);
        root.render(renderNode(entry.payload));
        mountedSlots.push({ root, slot, fileName: entry.fileName });
      }

      if (completedCount === 0 && chunk[0]) {
        onProgress?.({
          current: 0,
          total,
          currentLabel: chunk[0].fileName,
          batchIndex: batchIdx,
          batchCount,
          batchSize
        });
      }

      const sheetElements = await waitForBatchElements(mountedSlots);

      const renderedPdfs = await Promise.all(
        mountedSlots.map(async (entry, idx) => {
          const pdfBuffer = await renderElementToPdfArrayBuffer(sheetElements[idx], {
            pixelRatio: 2
          });
          completedCount += 1;
          onProgress?.({
            current: completedCount,
            total,
            currentLabel: entry.fileName,
            batchIndex: batchIdx,
            batchCount,
            batchSize
          });
          return { fileName: entry.fileName, pdfBuffer };
        })
      );

      renderedPdfs.forEach(({ fileName, pdfBuffer }) => {
        folder.file(fileName, pdfBuffer);
      });
    } finally {
      mountedSlots.forEach(({ root }) => {
        try {
          root.unmount();
        } catch {
          // Ignore unmount errors
        }
      });
      if (batchHost.parentNode) {
        batchHost.parentNode.removeChild(batchHost);
      }
    }

    // Yield frame between batches so UI repaints and GC reclaims batch DOM/canvases
    if (batchStart + batchSize < total) {
      await waitAnimationFrames(1);
    }
  }
}

export async function generateSalesInvoicesMasterZip(params: {
  invoices: any[];
  companyInfo: any;
  partnerInfo?: any;
  parties: any[];
  theme: InvoiceThemeConfig;
  folderName: string;
  financialYear: string;
  onProgress?: (progress: MasterZipProgress) => void;
}): Promise<{ fileCount: number; zipFileName: string; folderName: string }> {
  const {
    invoices,
    companyInfo,
    partnerInfo = null,
    parties = [],
    theme,
    folderName,
    financialYear,
    onProgress
  } = params;

  const validInvoices = (invoices || []).filter((inv) => !isRejectedRecord(inv));
  if (validInvoices.length === 0) {
    throw new Error('No valid sales invoices found for the selected period.');
  }

  const partyByName = new Map<string, any>();
  parties.forEach((p: any) => {
    const key = (p?.name || '').trim().toUpperCase();
    if (key) partyByName.set(key, p);
  });

  const zip = new JSZip();
  const safeFolderName = sanitizeZipName(folderName) || `Sales Invoices - ${financialYear}`;
  const folder = zip.folder(safeFolderName);
  if (!folder) {
    throw new Error('Unable to create ZIP folder.');
  }

  const usedNames = new Set<string>();
  const batchItems: BatchSlotItem<ReturnType<typeof buildGstInvoiceDocumentData>>[] =
    validInvoices.map((inv, idx) => {
      const partyName = (inv.customer_name || inv.vendor_name || 'Customer').trim();
      const billNo = (inv.invoice_number || inv.bill_number || String(idx + 1)).trim();
      const matchedCustomer = partyByName.get(partyName.toUpperCase()) || null;
      const fileName = makeUniquePdfFilename(
        `${partyName} ${billNo} - ${financialYear}`,
        usedNames
      );
      const docData = buildGstInvoiceDocumentData({
        invoice: inv,
        company: companyInfo,
        partnerInfo,
        customer: matchedCustomer
      });
      return { payload: docData, fileName };
    });

  await renderBatchToZipFolder({
    items: batchItems,
    folder,
    batchSize: PDF_BATCH_SIZE,
    renderNode: (docData) => React.createElement(GstInvoiceDocument, { data: docData, theme }),
    onProgress
  });

  const zipBlob = await zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 }
  });

  const zipFileName = `${safeFolderName}.zip`;
  triggerBlobDownload(zipBlob, zipFileName);

  return {
    fileCount: validInvoices.length,
    zipFileName,
    folderName: safeFolderName
  };
}

export async function generatePartyLedgersMasterZip(params: {
  parties: any[];
  salesData: any[];
  purchaseData: any[];
  companyInfo: any;
  dateRange?: { startDate?: string | null; endDate?: string | null };
  folderName: string;
  financialYear: string;
  onProgress?: (progress: MasterZipProgress) => void;
}): Promise<{ fileCount: number; skippedBlankCount: number; zipFileName: string; folderName: string }> {
  const {
    parties,
    salesData,
    purchaseData,
    companyInfo,
    dateRange,
    folderName,
    financialYear,
    onProgress
  } = params;

  const targetParties = parties || [];
  if (targetParties.length === 0) {
    throw new Error('No parties found to export.');
  }

  // Only include parties with actual ledger transactions inside the selected date range (skip blank ledgers)
  const activeEntries: Array<{ party: any; computation: PartyLedgerComputation }> = [];
  targetParties.forEach((party) => {
    const computation = buildPartyLedgerComputation({
      party,
      salesData,
      purchaseData,
      dateRange
    });
    if (computation.hasTransactions) {
      activeEntries.push({ party, computation });
    }
  });

  const skippedBlankCount = targetParties.length - activeEntries.length;

  if (activeEntries.length === 0) {
    throw new Error('No parties have ledger transactions in the selected date range.');
  }

  const zip = new JSZip();
  const safeFolderName = sanitizeZipName(folderName) || `Party Ledgers - ${financialYear}`;
  const folder = zip.folder(safeFolderName);
  if (!folder) {
    throw new Error('Unable to create ZIP folder.');
  }

  const usedNames = new Set<string>();
  const batchItems: BatchSlotItem<{ party: any; computation: PartyLedgerComputation }>[] =
    activeEntries.map((entry, idx) => {
      const partyName = (entry.party?.name || `Party ${idx + 1}`).trim();
      const fileName = makeUniquePdfFilename(
        `${partyName} Statement - ${financialYear}`,
        usedNames
      );
      return { payload: entry, fileName };
    });

  await renderBatchToZipFolder({
    items: batchItems,
    folder,
    batchSize: PDF_BATCH_SIZE,
    injectCss: PARTY_LEDGER_PRINT_CSS,
    renderNode: ({ party, computation }) =>
      React.createElement(PartyLedgerDocument, {
        party,
        companyInfo,
        ledgerRows: computation.rows,
        dateRange
      }),
    onProgress
  });

  const zipBlob = await zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 }
  });

  const zipFileName = `${safeFolderName}.zip`;
  triggerBlobDownload(zipBlob, zipFileName);

  return {
    fileCount: activeEntries.length,
    skippedBlankCount,
    zipFileName,
    folderName: safeFolderName
  };
}
