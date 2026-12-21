
import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { ChevronDown, Loader2, Save, ArrowLeft, Trash2, FileSpreadsheet, FileText, Calendar, RotateCcw, RotateCw, Lock, AlertTriangle, Plus, X, UserRound } from 'lucide-react';
import { exportCashbookEntryToExcel, exportCashbookEntryToPDF } from '../utils/exportHelper';
import { formatDate, parseDateFromInput, formatCurrency, getActiveCompanyId } from '../utils/helpers';
import { useLicense } from '../context/LicenseContext';
import { supabase } from '../lib/supabase';
import Modal from './Modal';
import PartyForm from './PartyForm';

interface CashbookRow {
  id: string;
  particulars: string;
  amount: string;
}

interface HistoryItem {
  income: CashbookRow[];
  expense: CashbookRow[];
}

interface CashbookSheetProps {
  initialData?: any;
  existingEntries?: any[];
  prevBalance?: number;
  prevDate?: string;
  onSave: (data: any) => void;
  onCancel: () => void;
}

const CashbookSheet: React.FC<CashbookSheetProps> = ({ initialData, existingEntries = [], prevBalance = 0, prevDate = 'Initial', onSave, onCancel }) => {
  const [showCloseWarning, setShowCloseWarning] = useState(false);
  const onCancelRef = useRef(onCancel);

  useEffect(() => {
    onCancelRef.current = onCancel;
  }, [onCancel]);
  const getTodayIso = () => {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  };

  const resolveIsoDate = (val?: string | null): string | null => {
    if (!val || typeof val !== 'string') return null;
    const trimmed = val.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      const dt = new Date(`${trimmed}T00:00:00`);
      return Number.isNaN(dt.getTime()) ? null : trimmed;
    }
    return parseDateFromInput(trimmed);
  };

  const [loading, setLoading] = useState(false);
  const [reportDate, setReportDate] = useState(''); 
  const [displayDate, setDisplayDate] = useState(''); 
  const [openingBalance, setOpeningBalance] = useState(0);
  const [openingBalanceInput, setOpeningBalanceInput] = useState('0.00');
  const [openingDateIso, setOpeningDateIso] = useState(() => getTodayIso());
  const [openingDateText, setOpeningDateText] = useState(() => formatDate(getTodayIso()));
  const openingDatePickerRef = useRef<HTMLInputElement>(null);

  // Party selection state
  const [parties, setParties] = useState<any[]>([]);
  const [partyName, setPartyName] = useState('');
  const [partyId, setPartyId] = useState<string | null>(null);
  const [partyDropdownOpen, setPartyDropdownOpen] = useState(false);
  const [partyModal, setPartyModal] = useState<{ isOpen: boolean; initialData: any | null; prefilledName: string }>({
    isOpen: false,
    initialData: null,
    prefilledName: ''
  });
  const partyComboboxRef = useRef<HTMLDivElement>(null);

  const loadParties = useCallback(async () => {
    const cid = getActiveCompanyId();
    if (!cid) {
      setParties([]);
      return;
    }
    try {
      const [{ data: vendorData }, { data: customerData }] = await Promise.all([
        supabase.from('vendors').select('*').eq('company_id', cid).not('is_deleted', 'is', true).order('name'),
        supabase.from('customers').select('*').eq('company_id', cid).not('is_deleted', 'is', true).order('name')
      ]);

      const partyMap = new Map<string, any>();
      (customerData || []).forEach((c: any) => {
        const key = c.name ? c.name.trim().toUpperCase() : String(c.id);
        partyMap.set(key, { ...c, party_type: c.party_type || 'customer', is_customer: true });
      });
      (vendorData || []).forEach((v: any) => {
        const key = v.name ? v.name.trim().toUpperCase() : String(v.id);
        partyMap.set(key, v);
      });

      const unified = Array.from(partyMap.values()).sort((a, b) =>
        String(a.name || '').localeCompare(String(b.name || ''))
      );
      setParties(unified);
    } catch (err) {
      console.error('Failed to load parties for Cashbook:', err);
    }
  }, []);

  useEffect(() => {
    loadParties();
    const handleSync = () => loadParties();
    window.addEventListener('workspaceSynced', handleSync);
    return () => window.removeEventListener('workspaceSynced', handleSync);
  }, [loadParties]);

  useEffect(() => {
    if (!partyDropdownOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (partyComboboxRef.current && !partyComboboxRef.current.contains(e.target as Node)) {
        setPartyDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [partyDropdownOpen]);

  const filteredParties = useMemo(() => {
    const q = partyName.trim().toLowerCase();
    if (!q) return parties;
    return parties.filter((p) => {
      const name = String(p.name || '').toLowerCase();
      const phone = String(p.phone || '').toLowerCase();
      const gstin = String(p.gstin || '').toLowerCase();
      return name.includes(q) || phone.includes(q) || gstin.includes(q);
    });
  }, [parties, partyName]);

  const exactPartyMatch = useMemo(() => {
    const target = partyName.trim().toUpperCase();
    if (!target) return null;
    return parties.find((p) => String(p.name || '').trim().toUpperCase() === target) || null;
  }, [parties, partyName]);
  
  const createEmptyRow = () => ({ id: Math.random().toString(36).substr(2, 9), particulars: '', amount: '' });

  const [incomeRows, setIncomeRows] = useState<CashbookRow[]>([]);
  const [expenseRows, setExpenseRows] = useState<CashbookRow[]>([]);

  // History State for Undo/Redo
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const isNavigatingHistory = useRef(false);

  const saveToHistory = useCallback((inc: CashbookRow[], exp: CashbookRow[]) => {
    if (isNavigatingHistory.current) return;

    const newSnapshot: HistoryItem = {
      income: JSON.parse(JSON.stringify(inc)),
      expense: JSON.parse(JSON.stringify(exp))
    };

    setHistory(prev => {
      const sliced = prev.slice(0, historyIndex + 1);
      if (sliced.length > 0) {
        const last = sliced[sliced.length - 1];
        if (JSON.stringify(last) === JSON.stringify(newSnapshot)) return sliced;
      }
      return [...sliced, newSnapshot].slice(-50);
    });
    setHistoryIndex(prev => prev + 1);
  }, [historyIndex]);

  useEffect(() => {
    const todayIso = getTodayIso();
    if (initialData) {
      const isoDate = initialData.date || todayIso;
      setReportDate(isoDate);
      setDisplayDate(formatDate(isoDate));
      
      const raw = initialData.raw_data || {};
      const inc = Array.isArray(raw.incomeRows) ? [...raw.incomeRows] : [];
      const exp = Array.isArray(raw.expenseRows) ? [...raw.expenseRows] : [];
      
      while (inc.length < 15) inc.push(createEmptyRow());
      while (exp.length < 15) exp.push(createEmptyRow());
      
      setIncomeRows(inc);
      setExpenseRows(exp);
      const initOpening = Number(raw.openingBalance) || 0;
      setOpeningBalance(initOpening);
      setOpeningBalanceInput(initOpening.toFixed(2));
      const savedOpeningIso = resolveIsoDate(raw.openingDateIso) || resolveIsoDate(raw.prevDate) || todayIso;
      setOpeningDateIso(savedOpeningIso);
      setOpeningDateText(formatDate(savedOpeningIso));
      setPartyName(String(raw.partyName || initialData.party_name || '').trim());
      setPartyId(raw.partyId || null);

      setHistory([{ income: inc, expense: exp }]);
      setHistoryIndex(0);
    } else {
      setReportDate(todayIso);
      setDisplayDate(formatDate(todayIso));
      const inc = Array(15).fill(null).map(createEmptyRow);
      const exp = Array(15).fill(null).map(createEmptyRow);
      setIncomeRows(inc);
      setExpenseRows(exp);
      const initOpening = Number(prevBalance) || 0;
      setOpeningBalance(initOpening);
      setOpeningBalanceInput(initOpening.toFixed(2));
      setOpeningDateIso(todayIso);
      setOpeningDateText(formatDate(todayIso));
      setPartyName('');
      setPartyId(null);

      setHistory([{ income: inc, expense: exp }]);
      setHistoryIndex(0);
    }
  }, [initialData, prevBalance, prevDate]);

  const calculateTotal = (rows: CashbookRow[]) => {
    return rows.reduce((acc, row) => acc + (parseFloat(row.amount) || 0), 0);
  };

  const incomeTotal = calculateTotal(incomeRows);
  const expenseTotal = calculateTotal(expenseRows);
  const balanceAfterIncome = openingBalance - incomeTotal;
  const closingBalance = balanceAfterIncome + expenseTotal;

  // Auto focus & select first input on mount
  useEffect(() => {
    const timer = setTimeout(() => {
      const firstInput = document.querySelector<HTMLInputElement>('input:not([disabled])');
      if (firstInput) {
        firstInput.focus();
        if (typeof firstInput.select === 'function' && !['date', 'checkbox', 'radio'].includes(firstInput.type)) {
          firstInput.select();
        }
      }
    }, 100);
    return () => clearTimeout(timer);
  }, []);

  const { isReadOnly } = useLicense();

  const executeSave = () => {
    if (loading || isReadOnly) return;
    setLoading(true);
    const resolvedReportIso = resolveIsoDate(displayDate) || reportDate || getTodayIso();
    const resolvedOpeningIso = resolveIsoDate(openingDateText) || openingDateIso || getTodayIso();
    const resolvedOpeningText = formatDate(resolvedOpeningIso);
    const trimmedPartyName = partyName.trim();
    const matchedParty = parties.find((p) => String(p.name || '').trim().toUpperCase() === trimmedPartyName.toUpperCase());
    onSave({ 
      id: initialData?.id, 
      date: resolvedReportIso, 
      partyName: trimmedPartyName,
      partyId: matchedParty?.id || partyId || null,
      openingBalance, 
      prevDate: resolvedOpeningText,
      openingDateIso: resolvedOpeningIso,
      incomeTotal, 
      expenseTotal, 
      balance: closingBalance, 
      incomeRows, 
      expenseRows 
    });
  };

  // Keyboard shortcuts (Ctrl+S, Esc)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (showCloseWarning || partyModal.isOpen) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        executeSave();
      } else if (e.key === 'Escape') {
        if (partyDropdownOpen) {
          e.preventDefault();
          setPartyDropdownOpen(false);
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        setShowCloseWarning(true);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [initialData, reportDate, displayDate, partyName, partyId, parties, openingBalance, openingDateIso, openingDateText, incomeTotal, expenseTotal, closingBalance, incomeRows, expenseRows, onSave, onCancel, loading, showCloseWarning, partyModal.isOpen, partyDropdownOpen]);

  useEffect(() => {
    if (!showCloseWarning) return;

    const handleWarningKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if (key === 'y') {
        e.preventDefault();
        e.stopPropagation();
        setShowCloseWarning(false);
        onCancelRef.current();
      } else if (key === 'n' || key === 'escape') {
        e.preventDefault();
        e.stopPropagation();
        setShowCloseWarning(false);
      }
    };

    window.addEventListener('keydown', handleWarningKeyDown, { capture: true });
    return () => {
      window.removeEventListener('keydown', handleWarningKeyDown, { capture: true });
    };
  }, [showCloseWarning]);

  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (partyModal.isOpen) return;
      if (e.ctrlKey && (e.key === 'z' || e.key === 'Z')) {
        e.preventDefault();
        handleUndo();
      } else if (e.ctrlKey && (e.key === 'y' || e.key === 'Y')) {
        e.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [history, historyIndex, partyModal.isOpen]);

  const handleUndo = () => {
    if (historyIndex > 0) {
      isNavigatingHistory.current = true;
      const prevState = history[historyIndex - 1];
      setIncomeRows(JSON.parse(JSON.stringify(prevState.income)));
      setExpenseRows(JSON.parse(JSON.stringify(prevState.expense)));
      setHistoryIndex(historyIndex - 1);
      setTimeout(() => { isNavigatingHistory.current = false; }, 10);
    }
  };

  const handleRedo = () => {
    if (historyIndex < history.length - 1) {
      isNavigatingHistory.current = true;
      const nextState = history[historyIndex + 1];
      setIncomeRows(JSON.parse(JSON.stringify(nextState.income)));
      setExpenseRows(JSON.parse(JSON.stringify(nextState.expense)));
      setHistoryIndex(historyIndex + 1);
      setTimeout(() => { isNavigatingHistory.current = false; }, 10);
    }
  };

  const handleDateBlur = () => {
    const iso = resolveIsoDate(displayDate);
    if (iso) {
      setReportDate(iso);
      setDisplayDate(formatDate(iso));
    } else {
      setDisplayDate(formatDate(reportDate));
    }
  };

  const handleOpeningDateBlur = () => {
    const iso = resolveIsoDate(openingDateText);
    if (iso) {
      setOpeningDateIso(iso);
      setOpeningDateText(formatDate(iso));
    } else {
      setOpeningDateText(formatDate(openingDateIso));
    }
  };

  const handleInputChange = (type: 'income' | 'expense', index: number, field: keyof CashbookRow, value: string) => {
    const setter = type === 'income' ? setIncomeRows : setExpenseRows;
    const rows = type === 'income' ? [...incomeRows] : [...expenseRows];
    rows[index] = { ...rows[index], [field]: value };
    setter(rows);
  };

  const handleBlur = () => {
    saveToHistory(incomeRows, expenseRows);
  };

  const removeRow = (type: 'income' | 'expense', index: number) => {
    const setter = type === 'income' ? setIncomeRows : setExpenseRows;
    const rows = type === 'income' ? [...incomeRows] : [...expenseRows];
    if (rows.length > 15) {
      rows.splice(index, 1);
    } else {
      rows[index] = createEmptyRow();
    }
    setter(rows);
    saveToHistory(type === 'income' ? rows : incomeRows, type === 'expense' ? rows : expenseRows);
  };

  const handleKeyDown = (type: 'income' | 'expense', index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    const rows = type === 'income' ? incomeRows : expenseRows;
    const setter = type === 'income' ? setIncomeRows : setExpenseRows;

    if (e.key === 'Enter') {
      e.preventDefault();
      if (index === rows.length - 1) {
        const newRows = [...rows, createEmptyRow()];
        setter(newRows);
        saveToHistory(type === 'income' ? newRows : incomeRows, type === 'expense' ? newRows : expenseRows);
      } else {
        const nextInput = (e.currentTarget.closest('tr')?.nextElementSibling?.querySelector('input')) as HTMLInputElement;
        nextInput?.focus();
      }
    }

    if (e.key === 'Delete' && e.currentTarget.value === '') {
      e.preventDefault();
      removeRow(type, index);
    }
  };

  const handleExportXLSX = async () => {
    const companyName = localStorage.getItem('activeCompanyName') || 'Workspace';
    const cleanIncome = incomeRows.filter(r => r.particulars.trim() !== '' && r.amount !== '');
    const cleanExpense = expenseRows.filter(r => r.particulars.trim() !== '' && r.amount !== '');
    await exportCashbookEntryToExcel(cleanIncome, cleanExpense, { companyName, date: reportDate, openingBalance, openingDateText, partyName: partyName.trim() });
  };

  const handleExportPDF = () => {
    const companyName = localStorage.getItem('activeCompanyName') || 'Workspace';
    const cleanIncome = incomeRows.filter(r => r.particulars.trim() !== '' && r.amount !== '');
    const cleanExpense = expenseRows.filter(r => r.particulars.trim() !== '' && r.amount !== '');
    exportCashbookEntryToPDF(cleanIncome, cleanExpense, { companyName, date: reportDate, openingBalance, openingDateText, partyName: partyName.trim() });
  };

  return (
    <div className="bg-white dark:bg-slate-900 w-full border border-slate-300 dark:border-slate-800 rounded-md flex flex-col h-full animate-in fade-in duration-300 overflow-hidden">
      {/* Utility Header */}
      <div className="flex flex-col sm:flex-row items-center justify-between px-4 sm:px-6 py-3 sm:py-2 liquid-glass-header shrink-0 gap-4 sticky top-0 z-10">
        <div className="flex items-center space-x-4 w-full sm:w-auto">
          <button onClick={() => setShowCloseWarning(true)} className="p-2 hover:bg-slate-200 dark:hover:bg-slate-800 rounded-full transition-colors text-slate-500 cursor-pointer">
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div className="flex flex-col">
            <h2 
              style={{ fontFamily: 'Ubuntu', fontWeight: 'normal', lineHeight: '30px' }}
              className="text-[14px] font-normal text-slate-900 dark:text-slate-100 uppercase tracking-tight truncate max-w-[150px] sm:max-w-none"
            >
              {localStorage.getItem('activeCompanyName') || 'Workspace'}
            </h2>
            <p className="text-[10px] font-medium text-slate-400 uppercase tracking-widest truncate max-w-[220px] sm:max-w-md">
              Daily Cash Statement{partyName.trim() ? ` • ${partyName.trim()}` : ''} - {displayDate}
            </p>
          </div>
        </div>
        <div className="flex items-center space-x-2 w-full sm:w-auto justify-end">
          <button onClick={handleExportPDF} className="flex items-center px-3 sm:px-4 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded text-slate-600 dark:text-slate-300 font-bold text-[11px] hover:bg-slate-50 transition-all uppercase">
            <FileText className="w-4 h-4 sm:mr-2 text-rose-500" /> <span className="hidden sm:inline">PDF</span>
          </button>
          <button onClick={handleExportXLSX} className="flex items-center px-3 sm:px-4 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded text-slate-600 dark:text-slate-300 font-bold text-[11px] hover:bg-slate-50 transition-all uppercase">
            <FileSpreadsheet className="w-4 h-4 sm:mr-2 text-emerald-500" /> <span className="hidden sm:inline">Excel</span>
          </button>
          <button 
            onClick={executeSave}
            disabled={loading || isReadOnly}
            title={isReadOnly ? 'Evaluation Expired - Read Only Mode' : ''}
            className={`px-4 sm:px-8 py-2 sm:py-1.5 rounded font-bold text-[12px] transition-all flex items-center ml-2 uppercase shadow-sm whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed ${
              isReadOnly
                ? 'bg-slate-300 dark:bg-slate-800 text-slate-500 cursor-not-allowed'
                : 'bg-primary text-white hover:bg-primary-dark cursor-pointer'
            }`}
          >
            {loading ? (
              <Loader2 className="w-4 h-4 animate-spin mr-2" />
            ) : isReadOnly ? (
              <Lock className="w-4 h-4 sm:mr-2" />
            ) : (
              <Save className="w-4 h-4 sm:mr-2" />
            )}
            <span className="hidden sm:inline">
              {isReadOnly ? 'Read Only' : initialData ? 'Update Entry' : 'Save Statement'}
            </span>
            <span className="sm:hidden">
              {isReadOnly ? 'Read Only' : initialData ? 'Update' : 'Save'}
            </span>
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-4 bg-slate-50/50 dark:bg-slate-950 flex flex-col space-y-4 custom-scrollbar">
        <div className="flex flex-col bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded p-4 shadow-sm space-y-4">
            <div className="flex justify-between items-center border-b border-slate-100 dark:border-slate-800 pb-3">
              <div className="flex items-center space-x-3">
                <label className="text-[11px] font-bold text-slate-400 uppercase tracking-widest">Stmt Date:</label>
                <input 
                  type="text" 
                  value={displayDate}
                  onChange={(e) => setDisplayDate(e.target.value)}
                  onBlur={handleDateBlur}
                  className="border-b border-slate-200 dark:border-slate-700 outline-none text-[13px] w-28 font-mono bg-transparent dark:text-white font-bold"
                />
              </div>
              <div className="flex items-center space-x-1">
                <button onClick={handleUndo} disabled={historyIndex <= 0} className={`p-1 ${historyIndex <= 0 ? 'opacity-20' : 'opacity-100 text-slate-400'}`}><RotateCcw className="w-4 h-4"/></button>
                <button onClick={handleRedo} disabled={historyIndex >= history.length - 1} className={`p-1 ${historyIndex >= history.length - 1 ? 'opacity-20' : 'opacity-100 text-slate-400'}`}><RotateCw className="w-4 h-4"/></button>
              </div>
            </div>

            {/* Statement For Party Row (above Opening Balance) */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 border-b border-slate-100 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2 shrink-0">
                <UserRound className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500" />
                <label className="text-[11px] sm:text-[12px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                  Statement For Party:
                </label>
              </div>
              <div className="flex items-center gap-2 flex-1 sm:max-w-lg justify-end">
                <div ref={partyComboboxRef} className="relative flex-1">
                  <div className="relative flex items-center">
                    <input
                      type="text"
                      value={partyName}
                      disabled={isReadOnly}
                      onFocus={() => setPartyDropdownOpen(true)}
                      onChange={(e) => {
                        const val = e.target.value.toUpperCase();
                        setPartyName(val);
                        const match = parties.find((p) => String(p.name || '').trim().toUpperCase() === val.trim());
                        setPartyId(match?.id || null);
                        setPartyDropdownOpen(true);
                      }}
                      placeholder="Select party from Parties module..."
                      aria-label="Statement for party"
                      className="w-full h-9 pl-3 pr-14 rounded border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/80 focus:bg-white dark:focus:bg-slate-800 focus:border-primary dark:focus:border-primary outline-none text-[12px] font-bold uppercase text-slate-900 dark:text-white placeholder:normal-case placeholder:font-normal placeholder:text-slate-400 dark:placeholder:text-slate-500 disabled:opacity-60 disabled:cursor-not-allowed transition-colors"
                    />
                    <div className="absolute right-1.5 flex items-center gap-0.5">
                      {partyName && !isReadOnly && (
                        <button
                          type="button"
                          onClick={() => {
                            setPartyName('');
                            setPartyId(null);
                          }}
                          title="Clear party"
                          className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded transition-colors cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={isReadOnly}
                        onClick={() => setPartyDropdownOpen((prev) => !prev)}
                        title="Toggle parties list"
                        className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded transition-colors cursor-pointer disabled:opacity-40"
                      >
                        <ChevronDown className={`w-3.5 h-3.5 transition-transform ${partyDropdownOpen ? 'rotate-180' : ''}`} />
                      </button>
                    </div>
                  </div>

                  {partyDropdownOpen && !isReadOnly && (
                    <div className="absolute left-0 right-0 mt-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md shadow-xl z-40 overflow-hidden">
                      <div className="max-h-56 overflow-y-auto custom-scrollbar divide-y divide-slate-100 dark:divide-slate-800">
                        {filteredParties.length > 0 ? (
                          filteredParties.map((p) => {
                            const pType = String(p.party_type || (p.is_customer ? 'customer' : 'vendor')).toLowerCase();
                            const typeLabel = pType === 'both' ? 'Customer & Vendor' : pType === 'vendor' ? 'Vendor' : 'Customer';
                            const isSelected = String(p.name || '').trim().toUpperCase() === partyName.trim().toUpperCase();
                            return (
                              <button
                                key={p.id || p.name}
                                type="button"
                                onMouseDown={(e) => {
                                  e.preventDefault();
                                  setPartyName(String(p.name || '').toUpperCase());
                                  setPartyId(p.id || null);
                                  setPartyDropdownOpen(false);
                                }}
                                className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 text-xs transition-colors cursor-pointer ${
                                  isSelected
                                    ? 'bg-primary/10 dark:bg-primary/20 text-primary dark:text-blue-300'
                                    : 'hover:bg-slate-50 dark:hover:bg-slate-800/80 text-slate-800 dark:text-slate-200'
                                }`}
                              >
                                <div className="min-w-0">
                                  <div className="font-bold uppercase truncate">{p.name}</div>
                                  {(p.phone || p.gstin) && (
                                    <div className="text-[10px] text-slate-400 dark:text-slate-500 font-mono truncate">
                                      {[p.phone, p.gstin].filter(Boolean).join(' • ')}
                                    </div>
                                  )}
                                </div>
                                <span className="shrink-0 text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400">
                                  {typeLabel}
                                </span>
                              </button>
                            );
                          })
                        ) : (
                          <div className="px-3 py-3 text-center text-[11px] text-slate-400 dark:text-slate-500">
                            {parties.length === 0 ? 'No parties created yet.' : `No party matching "${partyName.trim()}"`}
                          </div>
                        )}
                      </div>
                      <div className="border-t border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 p-1.5">
                        <button
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            setPartyDropdownOpen(false);
                            setPartyModal({
                              isOpen: true,
                              initialData: null,
                              prefilledName: exactPartyMatch ? '' : partyName.trim()
                            });
                          }}
                          className="w-full px-2.5 py-1.5 rounded bg-primary/10 hover:bg-primary/20 dark:bg-primary/20 dark:hover:bg-primary/30 text-primary dark:text-blue-300 font-bold text-[11px] uppercase tracking-wider flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>
                            {partyName.trim() && !exactPartyMatch
                              ? `Create "${partyName.trim()}" as New Party`
                              : 'Create New Party'}
                          </span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  disabled={isReadOnly}
                  onClick={() => {
                    setPartyDropdownOpen(false);
                    setPartyModal({
                      isOpen: true,
                      initialData: null,
                      prefilledName: exactPartyMatch ? '' : partyName.trim()
                    });
                  }}
                  title="Create New Party"
                  className="h-9 px-3 shrink-0 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold text-[11px] uppercase tracking-wider flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Plus className="w-3.5 h-3.5 text-primary" />
                  <span className="hidden sm:inline">New Party</span>
                </button>
              </div>
            </div>
            
            <div className="flex flex-col sm:flex-row sm:items-center justify-between text-[11px] sm:text-[13px] font-bold text-slate-900 dark:text-white uppercase tracking-tight gap-2">
              <div className="flex items-center flex-wrap gap-2">
                <span>OPENING BALANCE FOR DATE</span>
                <div className="relative inline-flex items-center">
                  <input
                    type="text"
                    value={openingDateText}
                    disabled={isReadOnly}
                    onChange={(e) => setOpeningDateText(e.target.value)}
                    onBlur={handleOpeningDateBlur}
                    aria-label="Opening balance date"
                    placeholder="DD/MM/YY"
                    className="border-b border-slate-300 dark:border-slate-600 focus:border-primary dark:focus:border-primary outline-none text-[12px] sm:text-[13px] w-28 pr-6 font-mono bg-transparent text-slate-900 dark:text-white font-bold disabled:opacity-60 disabled:cursor-not-allowed"
                  />
                  <button
                    type="button"
                    disabled={isReadOnly}
                    onClick={() => {
                      const picker = openingDatePickerRef.current;
                      if (!picker) return;
                      if (typeof (picker as any).showPicker === 'function') {
                        try {
                          (picker as any).showPicker();
                          return;
                        } catch {
                          // Fallback to focus/click below
                        }
                      }
                      picker.focus();
                      picker.click();
                    }}
                    className="absolute right-0 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-primary dark:text-slate-500 dark:hover:text-primary transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    title="Select opening balance date"
                    tabIndex={-1}
                  >
                    <Calendar className="w-3.5 h-3.5" />
                  </button>
                  <input
                    ref={openingDatePickerRef}
                    type="date"
                    value={openingDateIso}
                    disabled={isReadOnly}
                    onChange={(e) => {
                      const iso = e.target.value;
                      if (iso) {
                        setOpeningDateIso(iso);
                        setOpeningDateText(formatDate(iso));
                      }
                    }}
                    aria-hidden="true"
                    tabIndex={-1}
                    className="sr-only"
                  />
                </div>
              </div>
              <div className="inline-flex items-center justify-end gap-1 border-b border-slate-300 dark:border-slate-600 focus-within:border-primary dark:focus-within:border-primary">
                <span className="font-mono text-[14px] sm:text-[16px] text-slate-500 dark:text-slate-400 select-none">₹</span>
                <input
                  type="text"
                  inputMode="decimal"
                  value={openingBalanceInput}
                  disabled={isReadOnly}
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => {
                    const raw = e.target.value;
                    if (!/^-?\d*\.?\d*$/.test(raw)) return;
                    setOpeningBalanceInput(raw);
                    const parsed = parseFloat(raw);
                    setOpeningBalance(Number.isFinite(parsed) ? parsed : 0);
                  }}
                  onBlur={() => {
                    const parsed = parseFloat(openingBalanceInput);
                    const safeVal = Number.isFinite(parsed) ? parsed : 0;
                    setOpeningBalance(safeVal);
                    setOpeningBalanceInput(safeVal.toFixed(2));
                  }}
                  aria-label="Opening balance amount"
                  placeholder="0.00"
                  className="w-32 sm:w-40 text-right outline-none bg-transparent font-mono font-bold text-[14px] sm:text-[16px] text-slate-900 dark:text-white disabled:opacity-60 disabled:cursor-not-allowed"
                />
              </div>
            </div>
        </div>

        <div className="flex-1 flex flex-col min-h-0 border border-slate-300 dark:border-slate-800 rounded overflow-hidden bg-white dark:bg-slate-900 shadow-sm">
          <div className="flex flex-col lg:grid lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-slate-300 dark:divide-slate-800 flex-1 overflow-hidden">
            {/* Income Section */}
            <div className="flex flex-col overflow-hidden">
              <div className="bg-emerald-600 px-4 py-2 text-center text-white text-[12px] font-bold uppercase tracking-widest shrink-0">
                INCOME (INWARDS)
              </div>
              <div className="overflow-y-auto custom-scrollbar flex-1 overflow-x-auto">
                <table className="w-full text-[12px] border-collapse min-w-[300px]">
                  <thead className="sticky top-0 bg-slate-50 dark:bg-slate-800 z-20 border-b border-slate-200 dark:border-slate-700">
                    <tr className="text-slate-500 dark:text-slate-400 font-bold uppercase text-[9px] tracking-widest">
                      <th className="w-10 sm:w-12 py-2 border-r border-slate-200 dark:border-slate-700 text-center bg-amber-100/80 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 font-bold">SR</th>
                      <th className="py-2 px-3 text-left">PARTICULARS</th>
                      <th className="w-24 sm:w-32 py-2 px-3 text-right border-l border-slate-200 dark:border-slate-700">AMOUNT</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {incomeRows.map((row, idx) => (
                      <tr key={row.id} className="hover:bg-amber-50/40 dark:hover:bg-amber-900/10 group">
                        <td className="py-1 border-r border-slate-200 dark:border-slate-700 bg-amber-50/50 dark:bg-amber-950/30 text-amber-900/80 dark:text-amber-300 text-center font-mono select-none relative font-medium">
                          <span className="group-hover:hidden">{idx + 1}</span>
                          <button type="button" onClick={() => removeRow('income', idx)} className="hidden group-hover:flex absolute inset-0 items-center justify-center text-rose-400 hover:text-rose-600"><Trash2 className="w-3 h-3" /></button>
                        </td>
                        <td className="py-0"><input type="text" value={row.particulars} onChange={(e) => handleInputChange('income', idx, 'particulars', e.target.value)} onBlur={handleBlur} onKeyDown={(e) => handleKeyDown('income', idx, e)} className="w-full h-8 px-2 sm:px-3 outline-none bg-transparent font-medium text-slate-700 dark:text-slate-300 uppercase text-[10px] sm:text-[11px]" /></td>
                        <td className="py-0 border-l border-slate-200 dark:border-slate-700"><input type="text" value={row.amount} onChange={(e) => handleInputChange('income', idx, 'amount', e.target.value)} onBlur={handleBlur} onKeyDown={(e) => handleKeyDown('income', idx, e)} placeholder="0.00" className="w-full h-8 px-2 sm:px-3 text-right outline-none bg-transparent font-mono font-bold text-slate-900 dark:text-white" /></td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="sticky bottom-0 bg-white dark:bg-slate-900 border-t-2 border-slate-200 dark:border-slate-700">
                    <tr className="font-bold text-emerald-600">
                      <td colSpan={2} className="py-2 px-3 text-right text-[10px] sm:text-[11px] uppercase tracking-widest">TOTAL INWARD</td>
                      <td className="py-2 px-3 text-right font-mono text-[12px] sm:text-[14px]">{formatCurrency(incomeTotal, false)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>

            {/* Expense Section */}
            <div className="flex flex-col overflow-hidden">
              <div className="bg-rose-600 px-4 py-2 text-center text-white text-[12px] font-bold uppercase tracking-widest shrink-0">
                EXPENSE (OUTWARDS)
              </div>
              <div className="overflow-y-auto custom-scrollbar flex-1 overflow-x-auto">
                <table className="w-full text-[12px] border-collapse min-w-[300px]">
                  <thead className="sticky top-0 bg-slate-50 dark:bg-slate-800 z-20 border-b border-slate-200 dark:border-slate-700">
                    <tr className="text-slate-500 dark:text-slate-400 font-bold uppercase text-[9px] tracking-widest">
                      <th className="w-10 sm:w-12 py-2 border-r border-slate-200 dark:border-slate-700 text-center bg-amber-100/80 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 font-bold">SR</th>
                      <th className="py-2 px-3 text-left">PARTICULARS</th>
                      <th className="w-24 sm:w-32 py-2 px-3 text-right border-l border-slate-200 dark:border-slate-700">AMOUNT</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {expenseRows.map((row, idx) => (
                      <tr key={row.id} className="hover:bg-amber-50/40 dark:hover:bg-amber-900/10 group">
                        <td className="py-1 border-r border-slate-200 dark:border-slate-700 bg-amber-50/50 dark:bg-amber-950/30 text-amber-900/80 dark:text-amber-300 text-center font-mono select-none relative font-medium">
                          <span className="group-hover:hidden">{idx + 1}</span>
                          <button type="button" onClick={() => removeRow('expense', idx)} className="hidden group-hover:flex absolute inset-0 items-center justify-center text-rose-400 hover:text-rose-600"><Trash2 className="w-3 h-3" /></button>
                        </td>
                        <td className="py-0"><input type="text" value={row.particulars} onChange={(e) => handleInputChange('expense', idx, 'particulars', e.target.value)} onBlur={handleBlur} onKeyDown={(e) => handleKeyDown('expense', idx, e)} className="w-full h-8 px-2 sm:px-3 outline-none bg-transparent font-medium text-slate-700 dark:text-slate-300 uppercase text-[10px] sm:text-[11px]" /></td>
                        <td className="py-0 border-l border-slate-200 dark:border-slate-700"><input type="text" value={row.amount} onChange={(e) => handleInputChange('expense', idx, 'amount', e.target.value)} onBlur={handleBlur} onKeyDown={(e) => handleKeyDown('expense', idx, e)} placeholder="0.00" className="w-full h-8 px-2 sm:px-3 text-right outline-none bg-transparent font-mono font-bold text-slate-900 dark:text-white" /></td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="sticky bottom-0 bg-white dark:bg-slate-900 border-t-2 border-slate-200 dark:border-slate-700">
                    <tr className="font-bold text-rose-600">
                      <td colSpan={2} className="py-2 px-3 text-right text-[10px] sm:text-[11px] uppercase tracking-widest">TOTAL OUTWARD</td>
                      <td className="py-2 px-3 text-right font-mono text-[12px] sm:text-[14px]">{formatCurrency(expenseTotal, false)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          </div>

          {/* Bottom Summary Ledger */}
          <div className="bg-slate-100 dark:bg-slate-800 px-4 sm:px-8 py-4 shrink-0 grid grid-cols-1 gap-1 border-t-2 border-slate-300 dark:border-slate-700">
            <div className="flex justify-between text-[11px] sm:text-[13px] font-bold text-slate-700 dark:text-slate-300 uppercase">
              <span>Total Income</span>
              <span className="font-mono">{formatCurrency(incomeTotal)}</span>
            </div>
            <div className="flex justify-between text-[10px] sm:text-[12px] font-semibold text-slate-500 dark:text-slate-400 uppercase">
              <span>Balance After Income (Opening - Income)</span>
              <span className={`font-mono ${balanceAfterIncome < 0 ? 'text-rose-600 dark:text-rose-400' : ''}`}>
                {balanceAfterIncome < 0
                  ? `- Payable ${formatCurrency(Math.abs(balanceAfterIncome))}`
                  : formatCurrency(balanceAfterIncome)}
              </span>
            </div>
            <div className="flex justify-between text-[11px] sm:text-[13px] font-bold text-slate-700 dark:text-slate-300 uppercase">
              <span>Total Expense</span>
              <span className="font-mono">{formatCurrency(expenseTotal)}</span>
            </div>
            <div className="flex flex-col sm:flex-row sm:justify-between text-[12px] sm:text-[15px] font-bold text-slate-900 dark:text-white uppercase mt-2 pt-2 border-t border-slate-200 dark:border-slate-700 gap-1">
              <span className="max-w-[150px] sm:max-w-none">CLOSING BALANCE FOR DATE {displayDate}</span>
              {closingBalance < 0 ? (
                <span className="font-mono text-rose-600 dark:text-rose-400">
                  - Net Payable {formatCurrency(Math.abs(closingBalance))}
                </span>
              ) : (
                <span className="font-mono text-link">{formatCurrency(closingBalance)}</span>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Create New Party Modal */}
      <Modal
        isOpen={partyModal.isOpen}
        onClose={() => setPartyModal({ isOpen: false, initialData: null, prefilledName: '' })}
        title="Create New Party"
        maxWidth="max-w-5xl"
      >
        <PartyForm
          defaultType="both"
          initialData={partyModal.initialData}
          prefilledName={partyModal.prefilledName}
          onSubmit={(createdParty) => {
            setPartyModal({ isOpen: false, initialData: null, prefilledName: '' });
            if (createdParty?.name) {
              setPartyName(String(createdParty.name).toUpperCase());
              setPartyId(createdParty.id || null);
            }
            loadParties();
          }}
          onCancel={() => setPartyModal({ isOpen: false, initialData: null, prefilledName: '' })}
        />
      </Modal>

      {/* Confirmation Warning Dialog */}
      {showCloseWarning && (
        <div className="fixed inset-0 z-[1100] flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-md animate-in fade-in duration-150">
          <div className="bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-900/50 rounded-xl shadow-2xl p-6 max-w-md w-full flex flex-col items-center text-center animate-in zoom-in-95 duration-150">
            <div className="p-3 bg-amber-100 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 rounded-full mb-4">
              <AlertTriangle className="w-8 h-8" />
            </div>
            
            <h4 className="text-lg font-bold text-slate-900 dark:text-slate-100 mb-2">
              Confirm Close Form
            </h4>
            
            <p className="text-xs text-slate-600 dark:text-slate-300 mb-6 leading-relaxed">
              Are you sure you want to close this form? You will not be able to see the entered draft data by reopening this form.
            </p>

            <div className="flex items-center justify-center gap-3 w-full">
              <button
                type="button"
                onClick={() => setShowCloseWarning(false)}
                className="flex-1 px-4 py-2.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 font-bold uppercase text-[11px] tracking-wider rounded-lg transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <span>No</span>
                <span className="text-[9px] bg-slate-200 dark:bg-slate-700 px-1.5 py-0.5 rounded text-slate-500 dark:text-slate-400 font-mono">(N)</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setShowCloseWarning(false);
                  onCancelRef.current();
                }}
                className="flex-1 px-4 py-2.5 bg-rose-600 hover:bg-rose-700 text-white font-bold uppercase text-[11px] tracking-wider rounded-lg shadow-md transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <span>Yes</span>
                <span className="text-[9px] bg-rose-700 px-1.5 py-0.5 rounded text-rose-100 font-mono">(Y)</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default CashbookSheet;
