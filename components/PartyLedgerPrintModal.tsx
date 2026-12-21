import React, { useRef, useState } from 'react';
import { Printer, Share2, X } from 'lucide-react';
import { PartyLedgerDocument, PARTY_LEDGER_PRINT_CSS } from './PartyLedgerDocument';
import ShareModal from './ShareModal';
import { buildLedgerShareMessage } from '../utils/whatsappShare';
import { generatePartyLedgerPdfFile, generatePdfFileFromElement } from '../utils/sharePdfGenerator';

interface PartyLedgerPrintModalProps {
  isOpen: boolean;
  onClose: () => void;
  party: any;
  companyInfo?: any;
  ledgerRows?: any[];
  transactions?: any[];
  dateRange?: { startDate?: string; endDate?: string };
}

export const PartyLedgerPrintModal: React.FC<PartyLedgerPrintModalProps> = ({
  isOpen,
  onClose,
  party,
  companyInfo,
  ledgerRows = [],
  transactions = [],
  dateRange
}) => {
  const printSheetRef = useRef<HTMLDivElement>(null);
  const [isShareOpen, setIsShareOpen] = useState(false);

  if (!isOpen || !party) return null;

  let totalDebit = 0;
  let totalCredit = 0;
  (ledgerRows || []).forEach((r: any) => {
    totalDebit += Number(r.debit || 0);
    totalCredit += Number(r.credit || 0);
  });
  const closingBalance =
    ledgerRows && ledgerRows.length > 0
      ? Number(ledgerRows[ledgerRows.length - 1]?.balance || 0)
      : totalDebit - totalCredit;

  return (
    <div className="ledger-print-backdrop fixed inset-0 z-[200] flex items-center justify-center p-3 sm:p-6 bg-slate-900/60 backdrop-blur-sm animate-fadeIn print:p-0 print:bg-white print:static print:inset-auto print:z-auto">
      <style dangerouslySetInnerHTML={{ __html: PARTY_LEDGER_PRINT_CSS }} />

      <div className="ledger-print-container w-full max-w-[950px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[96vh] print:max-h-none print:border-none print:shadow-none print:rounded-none">
        <div className="print-modal-header flex items-center justify-between px-6 py-4 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 shrink-0 print:hidden">
          <div className="flex-1" />

          <div className="flex items-center gap-3">
            <span className="text-base font-semibold text-slate-800 dark:text-slate-100">
              Ledger Print Preview
            </span>
            <button
              type="button"
              onClick={() => setIsShareOpen(true)}
              className="flex items-center gap-2 px-4 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-100 text-xs font-semibold transition-colors cursor-pointer"
            >
              <Share2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>Share</span>
            </button>
            <div className="relative group inline-flex items-center">
              <button
                type="button"
                disabled
                className="flex items-center gap-2 bg-[#D32F2F]/70 text-white px-5 py-2 rounded-md font-semibold text-sm cursor-not-allowed shadow-none select-none transition-all"
                title="Print feature is currently not available in this device"
              >
                <span>Print Ledger</span>
                <Printer className="w-4 h-4" />
              </button>
              <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 px-3 py-1.5 bg-slate-900/95 text-white text-xs font-normal rounded-md shadow-xl whitespace-nowrap pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity duration-200 z-50 border border-slate-700">
                Print feature is currently not available in this device
                <div className="absolute top-full left-1/2 -translate-x-1/2 border-4 border-transparent border-t-slate-900/95" />
              </div>
            </div>
          </div>

          <div className="flex-1 flex justify-end">
            <button
              onClick={onClose}
              className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
              title="Close Preview"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="ledger-print-scroll flex-1 overflow-y-auto p-4 sm:p-8 bg-slate-100/80 dark:bg-slate-950 flex justify-center print:p-0 print:bg-white print:overflow-visible">
          <PartyLedgerDocument
            party={party}
            companyInfo={companyInfo}
            ledgerRows={ledgerRows}
            transactions={transactions}
            dateRange={dateRange}
            innerRef={printSheetRef}
            className="shadow-lg print:shadow-none"
          />
        </div>
      </div>

      <ShareModal
        isOpen={isShareOpen}
        onClose={() => setIsShareOpen(false)}
        payload={
          isShareOpen
            ? {
                title: `Share ${party?.name || 'Party'} Ledger`,
                documentType: 'Party Ledger',
                partyName: party?.name || '',
                partyPhone: party?.phone || '',
                partyId: party?.id || null,
                defaultMessage: buildLedgerShareMessage({
                  partyName: party?.name || '',
                  companyName: companyInfo?.name,
                  fromDate: dateRange?.startDate,
                  toDate: dateRange?.endDate,
                  totalDebit,
                  totalCredit,
                  closingBalance
                }),
                generatePdfFile: async () => {
                  if (printSheetRef.current) {
                    const cleanParty = (party?.name || 'Party')
                      .trim()
                      .replace(/[<>:"/\\|?*\x00-\x1F]+/g, '-')
                      .replace(/\s+/g, '_')
                      .slice(0, 48);
                    return generatePdfFileFromElement({
                      element: printSheetRef.current,
                      fileName: `${cleanParty || 'Party'}_Ledger_Statement.pdf`,
                      pixelRatio: 2.5
                    });
                  }
                  return generatePartyLedgerPdfFile({
                    party,
                    companyInfo,
                    ledgerRows,
                    transactions,
                    dateRange
                  });
                }
              }
            : null
        }
      />
    </div>
  );
};

export default PartyLedgerPrintModal;