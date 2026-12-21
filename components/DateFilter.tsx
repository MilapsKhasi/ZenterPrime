import React, { useState, useEffect, forwardRef, useImperativeHandle, useRef } from 'react';
import { ChevronDown } from 'lucide-react';

export interface DateFilterMeta {
  startDate: string | null;
  endDate: string | null;
  monthLabel: string; // e.g. 'April' or 'All Months'
  financialYearShort: string; // e.g. '2026-27'
  selectedMonth: string;
  selectedYear: string;
}

interface DateFilterProps {
  onFilterChange: (range: { startDate: string | null; endDate: string | null }) => void;
  onFilterMetaChange?: (meta: DateFilterMeta) => void;
}

export interface DateFilterHandle {
  focusYear: () => void;
  focusMonth: () => void;
}

const FULL_MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

const DateFilter = forwardRef<DateFilterHandle, DateFilterProps>(
  ({ onFilterChange, onFilterMetaChange }, ref) => {
    const currentYear = new Date().getFullYear();
    const [selectedYear, setSelectedYear] = useState(`This Year`);
    const [selectedMonth, setSelectedMonth] = useState('This Month');

    const yearRef = useRef<HTMLSelectElement>(null);
    const monthRef = useRef<HTMLSelectElement>(null);

    useImperativeHandle(ref, () => ({
      focusYear: () => yearRef.current?.focus(),
      focusMonth: () => monthRef.current?.focus(),
    }));

    const years = ['This Year', `${currentYear - 1}-${currentYear}`, `${currentYear}-${currentYear + 1}`];
    const months = ['This Month', 'All Months', ...FULL_MONTHS];

    useEffect(() => {
      const now = new Date();
      const currentYearNum = now.getFullYear();
      const currentMonthIdx = now.getMonth(); // 0-indexed (0 = Jan, 11 = Dec)

      let startYear = currentYearNum;
      if (selectedYear === 'This Year') {
        startYear = currentMonthIdx < 3 ? currentYearNum - 1 : currentYearNum;
      } else {
        const parts = selectedYear.split('-');
        if (parts.length === 2) {
          startYear = parseInt(parts[0], 10);
        }
      }
      const endYear = startYear + 1;
      const financialYearShort = `${startYear}-${String(endYear).slice(-2)}`;

      let targetMonthIdx = currentMonthIdx;
      let isAllMonths = false;

      if (selectedMonth === 'This Month') {
        targetMonthIdx = currentMonthIdx;
      } else if (selectedMonth === 'All Months') {
        isAllMonths = true;
      } else {
        const idx = FULL_MONTHS.indexOf(selectedMonth);
        targetMonthIdx = idx !== -1 ? idx : currentMonthIdx;
      }

      const monthLabel = isAllMonths ? 'All Months' : FULL_MONTHS[targetMonthIdx];

      let startDate: string | null = null;
      let endDate: string | null = null;

      if (isAllMonths) {
        startDate = `${startYear}-04-01`;
        endDate = `${endYear}-03-31`;
      } else {
        const calYear = targetMonthIdx >= 3 ? startYear : endYear;
        const monthStr = String(targetMonthIdx + 1).padStart(2, '0');
        startDate = `${calYear}-${monthStr}-01`;

        const lastDay = new Date(calYear, targetMonthIdx + 1, 0).getDate();
        const lastDayStr = String(lastDay).padStart(2, '0');
        endDate = `${calYear}-${monthStr}-${lastDayStr}`;
      }

      onFilterChange({ startDate, endDate });
      onFilterMetaChange?.({
        startDate,
        endDate,
        monthLabel,
        financialYearShort,
        selectedMonth,
        selectedYear
      });
    }, [selectedYear, selectedMonth]);

    return (
      <div className="flex space-x-2">
        <div className="relative">
          <select
            ref={yearRef}
            value={selectedYear}
            onChange={(e) => setSelectedYear(e.target.value)}
            style={{ height: '40px' }}
            className="appearance-none bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md pl-4 pr-10 text-xs font-normal text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700/50 cursor-pointer outline-none min-w-[110px] focus:border-primary focus:ring-1 focus:ring-primary transition-colors h-10"
          >
            {years.map((opt: string) => (
              <option key={opt} value={opt} className="bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200">
                {opt}
              </option>
            ))}
          </select>
          <ChevronDown className="w-3 h-3 absolute right-3 top-1/2 transform -translate-y-1/2 text-slate-400 pointer-events-none" />
        </div>

        <div className="relative">
          <select
            ref={monthRef}
            value={selectedMonth}
            onChange={(e) => setSelectedMonth(e.target.value)}
            style={{ height: '40px' }}
            className="appearance-none bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md pl-4 pr-10 text-xs font-normal text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700/50 cursor-pointer outline-none min-w-[110px] focus:border-primary focus:ring-1 focus:ring-primary transition-colors h-10"
          >
            {months.map((opt: string) => (
              <option key={opt} value={opt} className="bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200">
                {opt}
              </option>
            ))}
          </select>
          <ChevronDown className="w-3 h-3 absolute right-3 top-1/2 transform -translate-y-1/2 text-slate-400 pointer-events-none" />
        </div>
      </div>
    );
  }
);

export default DateFilter;
