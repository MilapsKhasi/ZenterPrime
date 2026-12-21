import React, { useEffect, useState, useRef } from 'react';
import { Check, Loader2, Palette, Printer, Share2, X } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { getActiveCompanyId, getAppSettings } from '../utils/helpers';
import {
  GstInvoiceDocument,
  buildGstInvoiceDocumentData,
  numberToWords
} from './GstInvoiceDocument';
import { InvoiceThemeCustomizerModal } from './InvoiceThemeCustomizerModal';
import {
  getTemplateById,
  loadInvoiceTheme,
  type InvoiceThemeConfig
} from '../utils/invoiceTheme';
import { buildInvoicePdfFilename, downloadInvoiceElementAsPdf } from '../utils/invoicePdfDownload';
import { generateInvoicePdfFile, generatePdfFileFromElement } from '../utils/sharePdfGenerator';
import ShareModal from './ShareModal';
import { buildDocumentShareMessage } from '../utils/whatsappShare';

export { numberToWords };

interface InvoicePrintModalProps {
  isOpen: boolean;
  onClose: () => void;
  invoice: any;
}

export const InvoicePrintModal: React.FC<InvoicePrintModalProps> = ({ isOpen, onClose, invoice }) => {
  const cid = getActiveCompanyId();
  const [company, setCompany] = useState<any>({});
  const [partnerInfo, setPartnerInfo] = useState<any>(null);
  const [customer, setCustomer] = useState<any>(null);
  const [invoiceTheme, setInvoiceTheme] = useState<InvoiceThemeConfig>(() => loadInvoiceTheme(cid));
  const [isThemeModalOpen, setIsThemeModalOpen] = useState(false);
  const [downloadState, setDownloadState] = useState<'idle' | 'generating' | 'done'>('idle');
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [isShareOpen, setIsShareOpen] = useState(false);
  const invoiceRef = useRef<HTMLDivElement>(null);
  const downloadResetTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (downloadResetTimerRef.current !== null) {
        window.clearTimeout(downloadResetTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!isOpen) {
      setDownloadState('idle');
      setDownloadError(null);
    }
  }, [isOpen]);

  useEffect(() => {
    setInvoiceTheme(loadInvoiceTheme(cid));
    const handleThemeUpdate = () => {
      setInvoiceTheme(loadInvoiceTheme(getActiveCompanyId()));
    };
    window.addEventListener('invoiceThemeChanged', handleThemeUpdate);
    return () => window.removeEventListener('invoiceThemeChanged', handleThemeUpdate);
  }, [cid, isOpen]);

  useEffect(() => {
    if (!isOpen || !invoice) return;

    const fetchDetails = async () => {
      let currentComp: any = null;
      if (cid) {
        const { data: comp } = await supabase.from('companies').select('*').eq('id', cid).maybeSingle();
        currentComp = comp;
        if (comp) setCompany(comp);
      }

      const raw = invoice?.items_raw || invoice?.items || {};
      const savedPartner = raw?.partner_company;
      const settings = getAppSettings();
      const partnerId = savedPartner?.id || settings.partnerCompanyId || currentComp?.partner_company_id;

      if (savedPartner && savedPartner.gstin) {
        setPartnerInfo(savedPartner);
      } else if (partnerId) {
        const { data: pComp } = await supabase.from('companies').select('*').eq('id', partnerId).maybeSingle();
        if (pComp && pComp.gstin) {
          setPartnerInfo(pComp);
        } else if (settings.partnerCompanyGstin) {
          setPartnerInfo({
            id: settings.partnerCompanyId,
            name: settings.partnerCompanyName,
            gstin: settings.partnerCompanyGstin,
            address: settings.partnerCompanyAddress
          });
        }
      } else {
        setPartnerInfo(null);
      }

      const partyName = invoice.customer_name || invoice.vendor_name;
      if (partyName && cid) {
        let { data: cust } = await supabase.from('vendors').select('*').eq('company_id', cid).eq('name', partyName).eq('is_deleted', false).maybeSingle();
        if (!cust) {
          const res = await supabase.from('customers').select('*').eq('company_id', cid).eq('name', partyName).eq('is_deleted', false).maybeSingle();
          cust = res.data;
        }
        if (cust) setCustomer(cust);
      }
    };
    fetchDetails();
  }, [isOpen, invoice, cid]);

  if (!isOpen || !invoice) return null;

  const docData = buildGstInvoiceDocumentData({
    invoice,
    company,
    partnerInfo,
    customer
  });

  const activeTemplate = getTemplateById(invoiceTheme.templateId);

  const handleDownloadInvoice = async () => {
    if (!invoiceRef.current || downloadState === 'generating') return;
    setDownloadError(null);
    setDownloadState('generating');

    if (downloadResetTimerRef.current !== null) {
      window.clearTimeout(downloadResetTimerRef.current);
      downloadResetTimerRef.current = null;
    }

    try {
      await downloadInvoiceElementAsPdf({
        element: invoiceRef.current,
        docTitle: docData.docTitle,
        invoiceNo: docData.invoiceNo,
        customerName: docData.customerName
      });
      setDownloadState('done');
      downloadResetTimerRef.current = window.setTimeout(() => {
        setDownloadState('idle');
        downloadResetTimerRef.current = null;
      }, 2200);
    } catch (err) {
      console.error('Failed to download invoice PDF:', err);
      setDownloadState('idle');
      setDownloadError('Could not generate the invoice PDF. Please try again.');
    }
  };

  return (
    <div className="invoice-print-backdrop fixed inset-0 z-[200] flex items-center justify-center p-3 sm:p-6 bg-slate-900/60 backdrop-blur-sm animate-fadeIn print:p-0 print:bg-white print:static print:inset-auto print:z-auto">
      <style dangerouslySetInnerHTML={{ __html: `
        @page {
          size: A4 portrait;
          margin: 0;
        }

        @media print {
          html, body {
            width: 210mm !important;
            height: 297mm !important;
            background: #ffffff !important;
            color: #000000 !important;
            margin: 0 !important;
            padding: 0 !important;
            overflow: hidden !important;
          }

          * {
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
            color-adjust: exact !important;
          }

          header, nav, aside, footer, .sidebar, .liquid-glass-header, .print-modal-header, .print\\:hidden, .toolbar, .no-print {
            display: none !important;
          }

          .invoice-print-backdrop {
            position: static !important;
            background: transparent !important;
            padding: 0 !important;
            margin: 0 !important;
            inset: auto !important;
            z-index: auto !important;
            overflow: visible !important;
            display: block !important;
            height: auto !important;
            max-height: none !important;
          }

          .invoice-print-container {
            position: static !important;
            border: none !important;
            box-shadow: none !important;
            border-radius: 0 !important;
            max-height: none !important;
            height: auto !important;
            overflow: visible !important;
            background: transparent !important;
            width: 210mm !important;
            max-width: 210mm !important;
          }

          .invoice-print-scroll {
            overflow: visible !important;
            padding: 0 !important;
            margin: 0 !important;
            background: transparent !important;
            display: block !important;
          }

          .exact-a4-page {
            box-shadow: none !important;
            margin: 0 !important;
            width: 210mm !important;
            height: 297mm !important;
            min-height: 297mm !important;
            max-height: 297mm !important;
            box-sizing: border-box !important;
            page-break-inside: avoid !important;
            break-inside: avoid !important;
            overflow: hidden !important;
            background: #ffffff !important;
          }

          tr {
            page-break-inside: avoid !important;
            break-inside: avoid !important;
          }
        }
      `}} />

      <div className="invoice-print-container w-full max-w-[960px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[96vh] print:max-h-none print:border-none print:shadow-none print:rounded-none">
        <div className="print-modal-header flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 shrink-0 print:hidden">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">Print Preview</span>
            <span className="text-slate-300 dark:text-slate-700">|</span>
            <span className="inline-flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 truncate">
              <span
                className="w-2.5 h-2.5 rounded-full shrink-0 border border-black/10"
                style={{ backgroundColor: invoiceTheme.accentColor }}
              />
              <span className="truncate">{activeTemplate.name}</span>
            </span>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setIsShareOpen(true)}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700/80 text-slate-700 dark:text-slate-100 text-xs font-medium transition-colors cursor-pointer"
            >
              <Share2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>Share</span>
            </button>

            <button
              type="button"
              onClick={() => setIsThemeModalOpen(true)}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700/80 text-slate-700 dark:text-slate-100 text-xs font-medium transition-colors cursor-pointer"
            >
              <Palette className="w-3.5 h-3.5 text-primary" />
              <span>Change template theme</span>
            </button>

            <button
              type="button"
              onClick={handleDownloadInvoice}
              disabled={downloadState === 'generating'}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-md font-semibold text-xs transition-colors cursor-pointer disabled:opacity-75 disabled:cursor-wait ${
                downloadState === 'done'
                  ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                  : 'bg-primary hover:bg-primary-dark text-white'
              }`}
              title="Download invoice PDF in exact selected template layout"
            >
              {downloadState === 'generating' ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Downloading...</span>
                </>
              ) : downloadState === 'done' ? (
                <>
                  <Check className="w-3.5 h-3.5" />
                  <span>Downloaded</span>
                </>
              ) : (
                <>
                  <Printer className="w-3.5 h-3.5" />
                  <span>Print Invoice</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
              title="Close Preview"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {downloadError && (
          <div className="px-5 py-2 bg-rose-50 dark:bg-rose-950/50 border-b border-rose-200 dark:border-rose-900 text-rose-700 dark:text-rose-300 text-xs flex items-center justify-between gap-2 print:hidden">
            <span>{downloadError}</span>
            <button
              type="button"
              onClick={() => setDownloadError(null)}
              className="text-rose-500 hover:text-rose-700 dark:hover:text-rose-200 cursor-pointer"
              aria-label="Dismiss error"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        <div className="invoice-print-scroll flex-1 overflow-y-auto p-4 sm:p-8 bg-slate-100/80 dark:bg-slate-950 flex justify-center print:p-0 print:bg-white print:overflow-visible">
          <GstInvoiceDocument
            data={docData}
            theme={invoiceTheme}
            innerRef={invoiceRef}
            className="shadow-lg print:shadow-none"
          />
        </div>
      </div>

      <InvoiceThemeCustomizerModal
        isOpen={isThemeModalOpen}
        onClose={() => setIsThemeModalOpen(false)}
        previewData={docData}
        onSaved={(savedTheme) => setInvoiceTheme(savedTheme)}
      />

      <ShareModal
        isOpen={isShareOpen}
        onClose={() => setIsShareOpen(false)}
        payload={
          isShareOpen
            ? {
                title: `Share ${docData.docTitle} #${docData.invoiceNo}`,
                documentType: docData.docTitle,
                partyName: docData.customerName,
                partyPhone: customer?.phone || invoice?.party_phone || '',
                partyId: customer?.id || invoice?.party_id || invoice?.customer_id || null,
                defaultMessage: buildDocumentShareMessage({
                  documentLabel: docData.docTitle,
                  docNumber: docData.invoiceNo,
                  date: invoice?.date,
                  partyName: docData.customerName,
                  taxableAmount: docData.taxableVal,
                  gstAmount: docData.gstVal,
                  grandTotal: docData.grandTotalVal,
                  status: invoice?.status,
                  outstanding: invoice?.outstanding,
                  companyName: docData.companyName
                }),
                generatePdfFile: async () => {
                  if (invoiceRef.current) {
                    const fileName = buildInvoicePdfFilename({
                      docTitle: docData.docTitle,
                      invoiceNo: docData.invoiceNo,
                      customerName: docData.customerName
                    });
                    return generatePdfFileFromElement({
                      element: invoiceRef.current,
                      fileName,
                      pixelRatio: 2.5
                    });
                  }
                  return generateInvoicePdfFile({
                    invoice,
                    companyId: cid,
                    companyInfo: company,
                    partnerInfo,
                    customer
                  });
                },
                onDownloadPdf: handleDownloadInvoice
              }
            : null
        }
      />
    </div>
  );
};

export default InvoicePrintModal;