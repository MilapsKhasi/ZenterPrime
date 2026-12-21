import { supabase } from '../lib/supabase';
import { formatCurrency, formatDate } from './helpers';

export function normalizeWhatsAppDigits(rawPhone?: string | null): string {
  if (!rawPhone) return '';
  const digits = String(rawPhone).replace(/[^\d]/g, '');
  if (digits.length < 8) return '';
  // Handle leading 0 on 11-digit Indian mobile numbers (e.g. 09876543210)
  if (digits.length === 11 && digits.startsWith('0')) {
    return `91${digits.slice(1)}`;
  }
  // Default 10-digit Indian mobile number to +91
  if (digits.length === 10) {
    return `91${digits}`;
  }
  return digits;
}

export function formatWhatsAppDisplayPhone(rawPhone?: string | null): string {
  const digits = normalizeWhatsAppDigits(rawPhone);
  if (!digits) return (rawPhone || '').trim();
  if (digits.length === 12 && digits.startsWith('91')) {
    return `+91 ${digits.slice(2, 7)} ${digits.slice(7)}`;
  }
  return `+${digits}`;
}

export function buildWhatsAppShareUrl(phone?: string | null, message?: string): string | null {
  const digits = normalizeWhatsAppDigits(phone);
  if (!digits) return null;
  const encodedText = encodeURIComponent(message || '');
  return `https://wa.me/${digits}?text=${encodedText}`;
}

export async function lookupPartyContact(
  companyId: string | number | null | undefined,
  partyName?: string | null
): Promise<{ id?: string | number; phone?: string } | null> {
  if (!companyId || !partyName?.trim()) return null;
  const trimmed = partyName.trim();

  try {
    const { data: vendors } = await supabase
      .from('vendors')
      .select('id, name, phone')
      .eq('company_id', companyId)
      .eq('is_deleted', false)
      .ilike('name', trimmed)
      .limit(1);

    if (vendors && vendors.length > 0) {
      return { id: vendors[0].id, phone: vendors[0].phone || '' };
    }

    const { data: customers } = await supabase
      .from('customers')
      .select('id, name, phone')
      .eq('company_id', companyId)
      .eq('is_deleted', false)
      .ilike('name', trimmed)
      .limit(1);

    if (customers && customers.length > 0) {
      return { id: customers[0].id, phone: customers[0].phone || '' };
    }
  } catch (err) {
    console.warn('Failed to look up party phone number:', err);
  }

  return null;
}

export function buildDocumentShareMessage(params: {
  documentLabel: string; // e.g. 'Sales Invoice', 'Purchase Bill', 'Delivery Challan', 'Purchase Order'
  docNumber?: string;
  date?: string;
  partyName?: string;
  taxableAmount?: number;
  gstAmount?: number;
  grandTotal: number;
  status?: string;
  outstanding?: number;
  companyName?: string;
}): string {
  const {
    documentLabel,
    docNumber,
    date,
    partyName,
    taxableAmount,
    gstAmount,
    grandTotal,
    status,
    outstanding,
    companyName
  } = params;

  const lines: string[] = [];
  lines.push(`*${documentLabel}${docNumber ? ` #${docNumber}` : ''}*`);
  if (companyName) lines.push(`From: *${companyName}*`);
  if (partyName) lines.push(`Party: ${partyName}`);
  if (date) lines.push(`Date: ${formatDate(date)}`);

  lines.push('');
  if (typeof taxableAmount === 'number' && taxableAmount > 0 && typeof gstAmount === 'number' && gstAmount > 0) {
    lines.push(`Taxable Value: ${formatCurrency(taxableAmount)}`);
    lines.push(`GST: ${formatCurrency(gstAmount)}`);
  }
  lines.push(`*Total Amount: ${formatCurrency(grandTotal || 0)}*`);

  if (typeof outstanding === 'number' && outstanding > 0.01) {
    lines.push(`Pending Balance: ${formatCurrency(outstanding)}`);
  } else if (status) {
    lines.push(`Status: ${status}`);
  }

  lines.push('');
  lines.push('Thank you for your business!');
  return lines.join('\n');
}

export function buildLedgerShareMessage(params: {
  partyName: string;
  companyName?: string;
  fromDate?: string;
  toDate?: string;
  totalDebit: number;
  totalCredit: number;
  closingBalance: number;
}): string {
  const {
    partyName,
    companyName,
    fromDate,
    toDate,
    totalDebit,
    totalCredit,
    closingBalance
  } = params;

  const balTag = closingBalance === 0 ? 'Nil' : closingBalance > 0 ? 'Dr (Receivable)' : 'Cr (Payable)';
  const lines: string[] = [];
  lines.push(`*Party Ledger Statement*`);
  if (companyName) lines.push(`From: *${companyName}*`);
  lines.push(`Account: *${partyName}*`);
  if (fromDate || toDate) {
    lines.push(`Period: ${fromDate ? formatDate(fromDate) : 'Start'} to ${toDate ? formatDate(toDate) : 'Present'}`);
  }
  lines.push('');
  lines.push(`Total Debit: ${formatCurrency(totalDebit || 0)}`);
  lines.push(`Total Credit: ${formatCurrency(totalCredit || 0)}`);
  lines.push(`*Closing Balance: ${formatCurrency(Math.abs(closingBalance || 0))} ${balTag}*`);
  lines.push('');
  lines.push('Please review and let us know if you have any questions.');
  return lines.join('\n');
}

export function buildVoucherShareMessage(params: {
  voucherType: 'Receipt' | 'Payment' | string;
  voucherNo?: string;
  date?: string;
  partyName: string;
  amount: number;
  account?: string;
  description?: string;
  companyName?: string;
}): string {
  const {
    voucherType,
    voucherNo,
    date,
    partyName,
    amount,
    account,
    description,
    companyName
  } = params;

  const lines: string[] = [];
  lines.push(`*${voucherType} Voucher${voucherNo ? ` #${voucherNo}` : ''}*`);
  if (companyName) lines.push(`From: *${companyName}*`);
  lines.push(`Party: ${partyName}`);
  if (date) lines.push(`Date: ${formatDate(date)}`);
  if (account) lines.push(`Mode / Account: ${account}`);
  lines.push('');
  lines.push(`*Amount: ${formatCurrency(amount || 0)}*`);
  if (description) lines.push(`Note: ${description}`);
  lines.push('');
  lines.push('Thank you!');
  return lines.join('\n');
}
