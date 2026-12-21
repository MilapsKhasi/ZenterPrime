import React, { useEffect } from 'react';
import { Calendar } from 'lucide-react';

export interface DateRangeMeta {
  startDate: string;
  endDate: string;
  financialYearShort: string; // e.g. '2026-27'
  rangeLabel: string; // e.g. '01 Apr 2026 - 30 Apr 2026'
  monthNameIfFullMonth: string | null;
}

const FULL_MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

const SHORT_MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'
];

export function getCurrentMonthRange(): { startDate: string; endDate: string } {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth();
  const monthStr = String(m + 1).padStart(2, '0');
  const lastDay = String(new Date(y, m + 1, 0).getDate()).padStart(2, '0');
  return {
    startDate: `${y}-${monthStr}-01`,
    endDate: `${y}-${monthStr}-${lastDay}`
  };
}

function formatShortDisplayDate(ymd: string): string {
  const parts = ymd.split('-');
  if (parts.length !== 3) return ymd;
  const y = parts[0];
  const mIdx = parseInt(parts[1], 10) - 1;
  const d = parts[2];
  const mon = SHORT_MONTHS[mIdx] || parts[1];
  return `${d} ${mon} ${y}`;
}

export function computeDateRangeMeta(startDate: string, endDate: string): DateRangeMeta {
  const refStr = startDate || endDate;
  let refDate = new Date();
  if (refStr) {
    const [yy, mm, dd] = refStr.split('-').map((n) => parseInt(n, 10));
    if (!isNaN(yy) && !isNaN(mm) && !isNaN(dd)) {
      refDate = new Date(yy, mm - 1, dd);
    }
  }

  const refYear = refDate.getFullYear();
  const refMonthIdx = refDate.getMonth();
  const fyStart = refMonthIdx < 3 ? refYear - 1 : refYear;
  const fyEnd = fyStart + 1;
  const financialYearShort = `${fyStart}-${String(fyEnd).slice(-2)}`;

  let monthNameIfFullMonth: string | null = null;
  if (startDate && endDate) {
    const [sy, sm, sd] = startDate.split('-').map((n) => parseInt(n, 10));
    const [ey, em, ed] = endDate.split('-').map((n) => parseInt(n, 10));
    if (sy === ey && sm === em && sd === 1) {
      const lastDayOfMonth = new Date(sy, sm, 0).getDate();
      if (ed === lastDayOfMonth) {
        monthNameIfFullMonth = FULL_MONTHS[sm - 1] || null;
      }
    }
  }

  const rangeLabel =
    startDate && endDate
      ? `${formatShortDisplayDate(startDate)} - ${formatShortDisplayDate(endDate)}`
      : startDate
      ? `From ${formatShortDisplayDate(startDate)}`
      : endDate
      ? `Up to ${formatShortDisplayDate(endDate)}`
      : 'All Dates';

  return {
    startDate,
    endDate,
    financialYearShort,
    rangeLabel,
    monthNameIfFullMonth
  };
}

interface DateRangeFilterProps {
  startDate: string;
  endDate: string;
  onChange: (range: { startDate: string; endDate: string }, meta: DateRangeMeta) => void;
}

const DateRangeFilter: React.FC<DateRangeFilterProps> = ({
  startDate,
  endDate,
  onChange
}) => {
  const onChangeRef = React.useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    const meta = computeDateRangeMeta(startDate, endDate);
    onChangeRef.current({ startDate, endDate }, meta);
  }, []);

  const handleFromChange = (val: string) => {
    const nextStart = val;
    const nextEnd = endDate && nextStart && nextStart > endDate ? nextStart : endDate;
    onChange(
      { startDate: nextStart, endDate: nextEnd },
      computeDateRangeMeta(nextStart, nextEnd)
    );
  };

  const handleToChange = (val: string) => {
    const nextEnd = val;
    const nextStart = startDate && nextEnd && nextEnd < startDate ? nextEnd : startDate;
    onChange(
      { startDate: nextStart, endDate: nextEnd },
      computeDateRangeMeta(nextStart, nextEnd)
    );
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex items-center h-10 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md px-3 gap-2 focus-within:border-primary focus-within:ring-1 focus-within:ring-primary transition-colors">
        <Calendar className="w-3.5 h-3.5 text-slate-400 shrink-0" />
        <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500 select-none">
          From
        </span>
        <input
          type="date"
          aria-label="From date"
          value={startDate}
          max={endDate || undefined}
          onChange={(e) => handleFromChange(e.target.value)}
          className="bg-transparent text-xs font-medium text-slate-700 dark:text-slate-200 outline-none cursor-pointer dark:[color-scheme:dark]"
        />
      </div>

      <span className="text-xs font-medium text-slate-400 dark:text-slate-500 select-none">
        to
      </span>

      <div className="flex items-center h-10 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md px-3 gap-2 focus-within:border-primary focus-within:ring-1 focus-within:ring-primary transition-colors">
        <Calendar className="w-3.5 h-3.5 text-slate-400 shrink-0" />
        <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500 select-none">
          To
        </span>
        <input
          type="date"
          aria-label="To date"
          value={endDate}
          min={startDate || undefined}
          onChange={(e) => handleToChange(e.target.value)}
          className="bg-transparent text-xs font-medium text-slate-700 dark:text-slate-200 outline-none cursor-pointer dark:[color-scheme:dark]"
        />
      </div>
    </div>
  );
};

export default DateRangeFilter;
