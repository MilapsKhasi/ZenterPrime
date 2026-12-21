import React from 'react';
import {
  formatDate,
  isRejectedRecord,
  isTransactionForParty,
  normalizeBill
} from '../utils/helpers';

export interface PartyLedgerRow {
  date: string;
  transaction: string;
  referenceNumber?: string;
  reference?: string;
  particulars?: string;
  debit: number;
  credit: number;
  balance: number;
}

export interface PartyLedgerComputation {
  rows: PartyLedgerRow[];
  totalDebit: number;
  totalCredit: number;
  finalBalance: number;
  transactionCount: number;
  hasTransactions: boolean;
}

function normalizeYmd(dateStr?: string | null): string | null {
  if (!dateStr) return null;
  const trimmed = String(dateStr).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return trimmed;
  }
  const parsed = new Date(trimmed);
  if (isNaN(parsed.getTime())) {
    if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
      return trimmed.slice(0, 10);
    }
    return null;
  }
  const y = parsed.getFullYear();
  const m = String(parsed.getMonth() + 1).padStart(2, '0');
  const d = String(parsed.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function buildPartyLedgerComputation(params: {
  party: any;
  salesData: any[];
  purchaseData: any[];
  dateRange?: { startDate?: string | null; endDate?: string | null };
}): PartyLedgerComputation {
  const { party, salesData = [], purchaseData = [], dateRange } = params;
  if (!party) {
    return {
      rows: [],
      totalDebit: 0,
      totalCredit: 0,
      finalBalance: 0,
      transactionCount: 0,
      hasTransactions: false
    };
  }

  const pType = (party.party_type || '').toLowerCase();
  const isDebtor = pType === 'customer' || pType === 'both' || party.is_customer === true;
  const openingBalanceVal = Number(party.balance) || 0;
  let carriedOpeningSigned = isDebtor ? openingBalanceVal : -openingBalanceVal;

  const allNormalized = [
    ...(purchaseData || []).map((b: any) => ({ ...normalizeBill(b), source: 'purchase_bills' })),
    ...(salesData || []).map((s: any) => ({ ...normalizeBill(s), source: 'sales_invoices' }))
  ].filter(Boolean);

  const partyTransactions = allNormalized.filter((v: any) => isTransactionForParty(v, party));

  interface LedgerEvent {
    date: string;
    transaction: string;
    referenceNumber: string;
    debit: number;
    credit: number;
    sortTime: number;
  }

  const events: LedgerEvent[] = [];

  partyTransactions.forEach((t: any) => {
    if (isRejectedRecord(t)) return;
    const amount = Number(t.grand_total) || 0;
    const docNo = t.invoice_number || t.bill_number || t.challan_number || '-';
    const tDate = t.date || '';
    const sortTime = tDate ? new Date(tDate).getTime() : 0;

    const isPaymentVoucher =
      t.items_raw?.is_payment_voucher === true ||
      t.items?.is_payment_voucher === true ||
      t.voucher_type === 'Receipt' ||
      t.voucher_type === 'Payment' ||
      t.items_raw?.voucher_type === 'Receipt' ||
      t.items_raw?.voucher_type === 'Payment';

    const isReceipt =
      isPaymentVoucher &&
      (t.items_raw?.voucher_type === 'Receipt' ||
        t.voucher_type === 'Receipt' ||
        t.source === 'sales_invoices' ||
        t.type === 'Sale' ||
        (t.invoice_number && t.invoice_number.startsWith('REC-')));

    const isSale = !isPaymentVoucher && (t.type === 'Sale' || t.source === 'sales_invoices');

    if (isPaymentVoucher) {
      const pDetailsRaw = t.items_raw?.payment_details || t.payment_details;
      const payments = Array.isArray(pDetailsRaw)
        ? pDetailsRaw
        : pDetailsRaw
        ? [pDetailsRaw]
        : [
            {
              payment_amount: amount,
              payment_date: tDate,
              payment_method: 'Cash'
            }
          ];

      payments.forEach((p: any) => {
        const pAmount = Number(p.payment_amount) || amount;
        const pDate = p.payment_date || tDate;
        const pTime = pDate ? new Date(pDate).getTime() : sortTime;

        if (isReceipt) {
          events.push({
            date: pDate,
            transaction: 'Receipt',
            referenceNumber: docNo,
            debit: 0,
            credit: pAmount,
            sortTime: pTime
          });
        } else {
          events.push({
            date: pDate,
            transaction: 'Payment',
            referenceNumber: docNo,
            debit: pAmount,
            credit: 0,
            sortTime: pTime
          });
        }
      });
    } else {
      if (isSale) {
        events.push({
          date: tDate,
          transaction: 'Sales Invoice',
          referenceNumber: docNo,
          debit: amount,
          credit: 0,
          sortTime
        });
      } else {
        events.push({
          date: tDate,
          transaction: 'Purchase Bill',
          referenceNumber: docNo,
          debit: 0,
          credit: amount,
          sortTime
        });
      }

      const pDetailsRaw = t.items_raw?.payment_details || t.payment_details;
      if (pDetailsRaw) {
        const pArray = Array.isArray(pDetailsRaw) ? pDetailsRaw : [pDetailsRaw];
        pArray.forEach((p: any) => {
          const pAmount = Number(p.payment_amount) || 0;
          if (pAmount > 0) {
            const pDate = p.payment_date || tDate;
            const pTime = pDate ? new Date(pDate).getTime() : sortTime;
            if (isSale) {
              events.push({
                date: pDate,
                transaction: 'Receipt',
                referenceNumber: docNo !== '-' ? `Ref: ${docNo}` : 'Receipt',
                debit: 0,
                credit: pAmount,
                sortTime: pTime + 1
              });
            } else {
              events.push({
                date: pDate,
                transaction: 'Payment',
                referenceNumber: docNo !== '-' ? `Ref: ${docNo}` : 'Payment',
                debit: pAmount,
                credit: 0,
                sortTime: pTime + 1
              });
            }
          }
        });
      }
    }
  });

  events.sort((a, b) => a.sortTime - b.sortTime);

  const startYmd = normalizeYmd(dateRange?.startDate);
  const endYmd = normalizeYmd(dateRange?.endDate);

  const periodEvents: LedgerEvent[] = [];
  events.forEach((evt) => {
    const evtYmd = normalizeYmd(evt.date);
    if (startYmd && evtYmd && evtYmd < startYmd) {
      carriedOpeningSigned += evt.debit - evt.credit;
      return;
    }
    if (endYmd && evtYmd && evtYmd > endYmd) {
      return;
    }
    periodEvents.push(evt);
  });

  const rows: PartyLedgerRow[] = [];
  let runningBalance = carriedOpeningSigned;

  rows.push({
    date: '-',
    transaction: 'Opening Balance',
    referenceNumber: '-',
    debit: carriedOpeningSigned > 0 ? carriedOpeningSigned : 0,
    credit: carriedOpeningSigned < 0 ? Math.abs(carriedOpeningSigned) : 0,
    balance: runningBalance
  });

  let totalDebit = rows[0].debit;
  let totalCredit = rows[0].credit;

  periodEvents.forEach((evt) => {
    runningBalance += evt.debit - evt.credit;
    totalDebit += evt.debit;
    totalCredit += evt.credit;

    rows.push({
      date: evt.date ? formatDate(evt.date) : '-',
      transaction: evt.transaction,
      referenceNumber: evt.referenceNumber,
      debit: evt.debit,
      credit: evt.credit,
      balance: runningBalance
    });
  });

  return {
    rows,
    totalDebit,
    totalCredit,
    finalBalance: runningBalance,
    transactionCount: periodEvents.length,
    hasTransactions: periodEvents.length > 0
  };
}

const formatLedgerDate = (dStr: string) => {
  if (!dStr) return '';
  const d = new Date(dStr);
  if (isNaN(d.getTime())) return dStr;
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = String(d.getFullYear()).slice(-2);
  return `${day}/${month}/${year}`;
};

const formatAmount = (num: number | undefined | null) => {
  if (num === undefined || num === null || isNaN(num)) return '0';
  const val = Number(num);
  if (Number.isInteger(val)) {
    return String(val);
  }
  return val.toFixed(2);
};

export const PARTY_LEDGER_PRINT_CSS = `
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

    .ledger-print-backdrop {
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

    .ledger-print-container {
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

    .ledger-print-scroll {
      overflow: visible !important;
      padding: 0 !important;
      margin: 0 !important;
      background: transparent !important;
      display: block !important;
    }

    .exact-ledger-page {
      box-shadow: none !important;
      margin: 0 !important;
      border: none !important;
      width: 210mm !important;
      height: 297mm !important;
      min-height: 297mm !important;
      max-height: 297mm !important;
      padding: 10mm !important;
      box-sizing: border-box !important;
      page-break-inside: avoid !important;
      break-inside: avoid !important;
      display: flex !important;
      flex-direction: column !important;
      justify-content: space-between !important;
      overflow: hidden !important;
      background: #ffffff !important;
    }

    tr {
      page-break-inside: avoid !important;
      break-inside: avoid !important;
    }
  }

  .exact-ledger-page {
    width: 210mm;
    min-height: 297mm;
    height: 297mm;
    padding: 10mm;
    background: #ffffff;
    box-sizing: border-box;
    position: relative;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
    font-size: 12px;
    line-height: 1.4;
    color: #1e293b;
  }

  .exact-ledger-page .ledger-table {
    width: 100%;
    table-layout: fixed;
    border-collapse: collapse;
  }

  .exact-ledger-page .ledger-table th {
    background-color: #D32F2F !important;
    color: #ffffff !important;
    font-weight: 600;
    font-size: 11.5px;
    text-transform: uppercase;
    padding: 8px 10px;
    letter-spacing: 0.3px;
    border: none;
  }

  .exact-ledger-page .ledger-table td {
    padding: 7px 10px;
    font-size: 12px;
    color: #1e293b;
    vertical-align: middle;
    border-bottom: 1px solid #f1f5f9;
  }

  .exact-ledger-page .col-party-desc   { width: 46%; text-align: left; }
  .exact-ledger-page .col-party-debit  { width: 18%; text-align: right; font-family: monospace; }
  .exact-ledger-page .col-party-credit { width: 18%; text-align: right; font-family: monospace; }
  .exact-ledger-page .col-party-bal    { width: 18%; text-align: right; font-family: monospace; }

  .exact-ledger-page .ledger-table tbody tr.empty-row td {
    border-bottom: 1px solid #f8fafc;
    height: 26px;
  }

  .exact-ledger-page .ledger-total-row-top td {
    border-top: 1.5px solid #0f172a !important;
    border-bottom: 1px solid #cbd5e1 !important;
    background-color: #F4F8FA !important;
    font-weight: 700;
    color: #0f172a;
    padding: 8px 10px;
  }

  .exact-ledger-page .ledger-total-row-bottom td {
    border-bottom: 2px solid #0f172a !important;
    background-color: #F4F8FA !important;
    font-weight: 800;
    color: #0f172a;
    padding: 8px 10px;
  }
`;

export interface PartyLedgerDocumentProps {
  party: any;
  companyInfo?: any;
  ledgerRows?: any[];
  transactions?: any[];
  dateRange?: { startDate?: string | null; endDate?: string | null };
  innerRef?: React.Ref<HTMLDivElement>;
  className?: string;
}

export const PartyLedgerDocument: React.FC<PartyLedgerDocumentProps> = ({
  party,
  companyInfo,
  ledgerRows = [],
  transactions = [],
  dateRange,
  innerRef,
  className = ''
}) => {
  if (!party) return null;

  let rows: any[] = [];
  if (ledgerRows && ledgerRows.length > 0) {
    rows = ledgerRows;
  } else if (transactions && transactions.length > 0) {
    let runningBalance = Number(party.balance) || 0;
    rows = transactions.map((t: any) => {
      const isInvoice =
        t.source === 'sales_invoices' ||
        t.type === 'Sale' ||
        (t.invoice_number && !t.invoice_number.startsWith('REC-'));
      const debit = isInvoice ? Number(t.grand_total) || 0 : 0;
      const credit = !isInvoice ? Number(t.grand_total) || 0 : 0;
      runningBalance += debit - credit;
      return {
        date: t.date,
        transaction: isInvoice
          ? `Invoice #${t.invoice_number || t.bill_number || ''}`
          : `Payment #${t.reference || t.invoice_number || ''}`,
        reference: t.invoice_number || t.bill_number || '',
        debit,
        credit,
        balance: runningBalance
      };
    });
  }

  let totalDebit = 0;
  let totalCredit = 0;
  rows.forEach((r: any) => {
    totalDebit += Number(r.debit || 0);
    totalCredit += Number(r.credit || 0);
  });

  const lastRow = rows.length > 0 ? rows[rows.length - 1] : null;
  const closingBalance = lastRow ? Number(lastRow.balance || 0) : totalDebit - totalCredit;

  let fromDate = dateRange?.startDate ? formatLedgerDate(dateRange.startDate) : '';
  let toDate = dateRange?.endDate ? formatLedgerDate(dateRange.endDate) : '';

  if (!fromDate && rows.length > 0) {
    const validDates = rows.map((r: any) => r.date).filter((d: string) => d && d !== '-');
    if (validDates.length > 0) {
      fromDate = formatLedgerDate(validDates[0]);
    }
  }
  if (!toDate && rows.length > 0) {
    const validDates = rows.map((r: any) => r.date).filter((d: string) => d && d !== '-');
    if (validDates.length > 0) {
      toDate = formatLedgerDate(validDates[validDates.length - 1]);
    }
  }

  if (!fromDate) fromDate = '01/04/26';
  if (!toDate) toDate = '31/03/27';

  const companyName = companyInfo?.name || 'ZENTERPRIME';
  const companyGstin = companyInfo?.gstin || '';
  const fullAddress = companyInfo?.address || '';

  const addressParts = fullAddress
    .split(',')
    .map((s: string) => s.trim())
    .filter(Boolean);
  const midPoint = Math.ceil(addressParts.length / 2);
  const addressLine1 = addressParts.slice(0, midPoint).join(', ');
  const addressLine2 = addressParts.slice(midPoint).join(', ');

  const blankRowsNeeded = Math.max(0, 10 - rows.length);

  return (
    <div ref={innerRef} className={`exact-ledger-page ${className}`}>
      <div>
        <div className="text-center pt-1 pb-3 space-y-1">
          <h1 className="text-2xl font-bold text-slate-900 tracking-wide uppercase">
            {companyName}
          </h1>
          {companyGstin && (
            <p className="text-xs font-semibold text-slate-800 font-mono">
              GSTIN : {companyGstin}
            </p>
          )}
          {addressLine1 && <p className="text-xs text-slate-600">{addressLine1}</p>}
          {addressLine2 && <p className="text-xs text-slate-600">{addressLine2}</p>}
        </div>

        <div className="text-center my-3 text-xs text-slate-700 font-medium">
          <span>
            Statement from : <strong className="font-mono text-slate-900">{fromDate}</strong>
          </span>
          <span className="mx-3 text-slate-400">|</span>
          <span>
            Statement to : <strong className="font-mono text-slate-900">{toDate}</strong>
          </span>
        </div>

        <div className="mb-3 text-xs">
          <span className="font-semibold text-slate-700">Account : </span>
          <span className="font-bold text-slate-900 uppercase">{party?.name}</span>
        </div>

        <div className="mb-4">
          <table className="ledger-table">
            <thead>
              <tr>
                <th className="col-party-desc">Particulars</th>
                <th className="col-party-debit">Debit</th>
                <th className="col-party-credit">Credit</th>
                <th className="col-party-bal">Balance</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row: any, idx: number) => {
                const desc = row.particulars || row.transaction || '';
                const isPayment =
                  desc.toLowerCase().includes('payment') ||
                  desc.toLowerCase().includes('receipt');
                const refRaw = row.reference || (row.referenceNumber && row.referenceNumber !== '-' ? row.referenceNumber : '');
                const refStr = refRaw && !desc.includes(refRaw) ? ` #${refRaw}` : '';
                const datePrefix = row.date && row.date !== '-' ? `${row.date} · ` : '';
                const fullTitle = `${datePrefix}${desc}${refStr}`;

                return (
                  <tr key={`row-${idx}`}>
                    <td
                      className={`col-party-desc ${
                        isPayment
                          ? 'pl-8 text-slate-600 font-normal'
                          : 'text-slate-900 font-semibold'
                      }`}
                    >
                      {fullTitle}
                    </td>
                    <td className="col-party-debit font-mono font-medium">
                      {row.debit > 0 ? formatAmount(row.debit) : ''}
                    </td>
                    <td className="col-party-credit font-mono font-medium">
                      {row.credit > 0 ? formatAmount(row.credit) : ''}
                    </td>
                    <td className="col-party-bal font-mono font-semibold text-slate-900">
                      {formatAmount(row.balance)}
                    </td>
                  </tr>
                );
              })}
              {Array.from({ length: blankRowsNeeded }).map((_, idx) => (
                <tr key={`blank-${idx}`} className="empty-row">
                  <td colSpan={4}>&nbsp;</td>
                </tr>
              ))}
            </tbody>

            <tfoot>
              <tr className="ledger-total-row-top">
                <td className="col-party-desc font-bold text-slate-900">Total</td>
                <td className="col-party-debit font-mono font-bold text-slate-900">
                  {formatAmount(totalDebit)}
                </td>
                <td className="col-party-credit font-mono font-bold text-slate-900">
                  {formatAmount(totalCredit)}
                </td>
                <td className="col-party-bal font-mono font-bold"></td>
              </tr>
              <tr className="ledger-total-row-bottom">
                <td className="col-party-desc font-bold text-slate-900">
                  Net Closing Balance
                </td>
                <td colSpan={2} className="col-party-debit"></td>
                <td className="col-party-bal font-mono font-extrabold text-slate-900 text-sm">
                  {formatAmount(closingBalance)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>

      <div className="pt-2 text-center text-[10px] text-slate-400"></div>
    </div>
  );
};
