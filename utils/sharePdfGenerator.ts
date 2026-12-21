import React from 'react';
import { createRoot } from 'react-dom/client';
import {
  GstInvoiceDocument,
  buildGstInvoiceDocumentData
} from '../components/GstInvoiceDocument';
import {
  PartyLedgerDocument,
  PARTY_LEDGER_PRINT_CSS
} from '../components/PartyLedgerDocument';
import {
  buildInvoicePdfFilename,
  renderElementToPdfArrayBuffer
} from './invoicePdfDownload';
import { loadInvoiceTheme } from './invoiceTheme';
import {
  getActiveCompanyId,
  getAppSettings,
  getEffectiveCompanyInfo
} from './helpers';
import { supabase } from '../lib/supabase';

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

async function waitForRenderedSheet(
  host: HTMLElement,
  selector: string,
  maxFrames = 15
): Promise<HTMLElement> {
  if (typeof document !== 'undefined' && 'fonts' in document) {
    try {
      await document.fonts.ready;
    } catch {
      // Ignore font readiness errors
    }
  }

  for (let i = 0; i < maxFrames; i += 1) {
    await waitAnimationFrames(2);
    const el = host.querySelector(selector) as HTMLElement | null;
    if (el && el.offsetWidth > 0 && el.offsetHeight > 0) {
      return el;
    }
  }

  throw new Error('Unable to prepare printable PDF layout.');
}

async function resolveCompanyAndPartner(
  cid: string | null | undefined,
  invoice?: any,
  providedCompany?: any,
  providedPartner?: any
): Promise<{ company: any; partnerInfo: any }> {
  let company = providedCompany || null;
  if (!company && cid) {
    try {
      const { data: comp } = await supabase
        .from('companies')
        .select('*')
        .eq('id', cid)
        .maybeSingle();
      if (comp) {
        const eff = getEffectiveCompanyInfo(comp);
        company = {
          ...comp,
          name: eff.name || comp.name,
          gstin: eff.gstin || comp.gstin,
          address: eff.address || comp.address
        };
      }
    } catch {
      // Fallback to empty company info
    }
  }

  let partnerInfo = providedPartner || null;
  if (!partnerInfo) {
    const raw = invoice?.items_raw || invoice?.items || {};
    const savedPartner = raw?.partner_company;
    if (savedPartner && savedPartner.gstin) {
      partnerInfo = savedPartner;
    } else {
      const settings = getAppSettings();
      const partnerId = settings.partnerCompanyId || company?.partner_company_id;
      if (partnerId) {
        try {
          const { data: pComp } = await supabase
            .from('companies')
            .select('*')
            .eq('id', partnerId)
            .maybeSingle();
          if (pComp && pComp.gstin) {
            partnerInfo = pComp;
          }
        } catch {
          // Ignore lookup error
        }
      }
      if (!partnerInfo && settings.partnerCompanyGstin) {
        partnerInfo = {
          id: settings.partnerCompanyId,
          name: settings.partnerCompanyName,
          gstin: settings.partnerCompanyGstin,
          address: settings.partnerCompanyAddress
        };
      }
    }
  }

  return { company: company || {}, partnerInfo };
}

async function resolveCustomerRecord(
  cid: string | null | undefined,
  partyName: string,
  providedCustomer?: any,
  parties?: any[]
): Promise<any> {
  if (providedCustomer) return providedCustomer;
  const cleanName = (partyName || '').trim();
  if (!cleanName) return null;

  if (parties && parties.length > 0) {
    const match = parties.find(
      (p) => (p?.name || '').trim().toLowerCase() === cleanName.toLowerCase()
    );
    if (match) return match;
  }

  if (!cid) return null;

  try {
    const { data: vData } = await supabase
      .from('vendors')
      .select('*')
      .eq('company_id', cid)
      .eq('is_deleted', false)
      .ilike('name', cleanName)
      .limit(1);
    if (vData && vData.length > 0) return vData[0];

    const { data: cData } = await supabase
      .from('customers')
      .select('*')
      .eq('company_id', cid)
      .eq('is_deleted', false)
      .ilike('name', cleanName)
      .limit(1);
    if (cData && cData.length > 0) return cData[0];
  } catch {
    // Fallback to null
  }

  return null;
}

export async function generatePdfFileFromElement(params: {
  element: HTMLElement;
  fileName: string;
  pixelRatio?: number;
}): Promise<File> {
  const { element, fileName, pixelRatio = 2.5 } = params;
  const safeName = fileName.toLowerCase().endsWith('.pdf') ? fileName : `${fileName}.pdf`;
  const buffer = await renderElementToPdfArrayBuffer(element, { pixelRatio });
  return new File([buffer], safeName, { type: 'application/pdf' });
}

export async function generateInvoicePdfFile(params: {
  invoice: any;
  companyId?: string | null;
  companyInfo?: any;
  partnerInfo?: any;
  customer?: any;
  parties?: any[];
  docTitleOverride?: string;
}): Promise<File> {
  const cid = params.companyId || getActiveCompanyId();
  const { company, partnerInfo } = await resolveCompanyAndPartner(
    cid,
    params.invoice,
    params.companyInfo,
    params.partnerInfo
  );

  const partyName =
    params.invoice?.customer_name ||
    params.invoice?.vendor_name ||
    params.invoice?.supplier_name ||
    params.customer?.name ||
    '';

  const customer = await resolveCustomerRecord(
    cid,
    partyName,
    params.customer,
    params.parties
  );

  const theme = loadInvoiceTheme(cid);
  const docData = buildGstInvoiceDocumentData({
    invoice: params.invoice,
    company,
    partnerInfo,
    customer
  });

  if (params.docTitleOverride) {
    docData.docTitle = params.docTitleOverride;
  }

  const host = document.createElement('div');
  host.style.position = 'fixed';
  host.style.left = '-12000px';
  host.style.top = '0';
  host.style.width = '210mm';
  host.style.zIndex = '-1';
  host.style.pointerEvents = 'none';
  host.style.background = '#ffffff';
  document.body.appendChild(host);

  const root = createRoot(host);
  try {
    root.render(React.createElement(GstInvoiceDocument, { data: docData, theme }));
    const sheetEl = await waitForRenderedSheet(host, '.exact-a4-page');
    const fileName = buildInvoicePdfFilename({
      docTitle: docData.docTitle,
      invoiceNo: docData.invoiceNo,
      customerName: docData.customerName
    });
    return await generatePdfFileFromElement({
      element: sheetEl,
      fileName,
      pixelRatio: 2.5
    });
  } finally {
    try {
      root.unmount();
    } catch {
      // Ignore unmount errors
    }
    if (host.parentNode) {
      host.parentNode.removeChild(host);
    }
  }
}

export async function generatePartyLedgerPdfFile(params: {
  party: any;
  companyInfo?: any;
  ledgerRows: any[];
  transactions?: any[];
  dateRange?: { startDate?: string; endDate?: string };
  companyId?: string | null;
}): Promise<File> {
  const cid = params.companyId || getActiveCompanyId();
  const { company } = await resolveCompanyAndPartner(cid, null, params.companyInfo, null);

  const host = document.createElement('div');
  host.style.position = 'fixed';
  host.style.left = '-12000px';
  host.style.top = '0';
  host.style.width = '210mm';
  host.style.zIndex = '-1';
  host.style.pointerEvents = 'none';
  host.style.background = '#ffffff';

  const styleEl = document.createElement('style');
  styleEl.textContent = PARTY_LEDGER_PRINT_CSS;
  host.appendChild(styleEl);

  const renderSlot = document.createElement('div');
  host.appendChild(renderSlot);
  document.body.appendChild(host);

  const root = createRoot(renderSlot);
  try {
    root.render(
      React.createElement(PartyLedgerDocument, {
        party: params.party,
        companyInfo: company,
        ledgerRows: params.ledgerRows,
        transactions: params.transactions,
        dateRange: params.dateRange
      })
    );
    const sheetEl = await waitForRenderedSheet(host, '.exact-ledger-page');
    const cleanParty = (params.party?.name || 'Party')
      .trim()
      .replace(/[<>:"/\\|?*\x00-\x1F]+/g, '-')
      .replace(/\s+/g, '_')
      .slice(0, 48);
    const fileName = `${cleanParty || 'Party'}_Ledger_Statement.pdf`;

    return await generatePdfFileFromElement({
      element: sheetEl,
      fileName,
      pixelRatio: 2.5
    });
  } finally {
    try {
      root.unmount();
    } catch {
      // Ignore unmount errors
    }
    if (host.parentNode) {
      host.parentNode.removeChild(host);
    }
  }
}

export function downloadPdfFile(file: File): void {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function canNativeShareFile(file: File | null | undefined): boolean {
  if (!file || typeof navigator === 'undefined') return false;
  if (typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') {
    return false;
  }
  try {
    return navigator.canShare({ files: [file] });
  } catch {
    return false;
  }
}

export function formatFileSize(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
