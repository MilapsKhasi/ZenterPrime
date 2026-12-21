import React from 'react';
import {
  FileSpreadsheet,
  FileText,
  Printer,
  FolderArchive,
  AlertCircle,
  Download,
  ChevronRight
} from 'lucide-react';
import Modal from './Modal';
import { useSecurityDemo } from '../context/SecurityDemoContext';

export type ExportFormatType = 'excel' | 'csv' | 'pdf' | 'master_zip';

export interface MasterZipOptionConfig {
  visible?: boolean;
  enabled: boolean;
  title?: string;
  description: string;
  disabledReason?: string;
}

export interface MasterZipProgressState {
  current: number;
  total: number;
  currentLabel: string;
  batchIndex?: number;
  batchCount?: number;
  batchSize?: number;
}

interface ExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  onExport: (type: ExportFormatType) => void | Promise<void>;
  reportName: string;
  masterZipOption?: MasterZipOptionConfig;
  masterZipProgress?: MasterZipProgressState | null;
  masterZipError?: string | null;
}

const ExportOption = ({
  icon: Icon,
  title,
  desc,
  onClick,
  disabled = false,
  variant = 'default',
  isLoading = false
}: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  desc: string;
  onClick?: () => void;
  disabled?: boolean;
  variant?: 'default' | 'primary' | 'zip';
  isLoading?: boolean;
}) => {
  const iconWrapperClasses =
    variant === 'primary'
      ? 'bg-primary/15 dark:bg-primary/20 text-primary'
      : variant === 'zip'
      ? 'bg-amber-500/15 dark:bg-amber-500/20 text-amber-600 dark:text-amber-400 border border-amber-500/20 dark:border-amber-400/25'
      : 'bg-slate-100 dark:bg-slate-700/80 text-slate-600 dark:text-slate-300 group-hover:text-slate-900 dark:group-hover:text-white';

  const cardClasses = isLoading
    ? 'bg-amber-50/70 dark:bg-amber-950/25 border-amber-400/80 dark:border-amber-500/50 cursor-wait'
    : disabled
    ? 'bg-slate-50 dark:bg-slate-900/60 border-slate-200 dark:border-slate-800 cursor-not-allowed opacity-55'
    : variant === 'zip'
    ? 'bg-gradient-to-br from-amber-50/60 via-white to-white dark:from-amber-950/20 dark:via-slate-800/70 dark:to-slate-800/60 border-amber-200/90 dark:border-amber-500/30 hover:border-amber-400 dark:hover:border-amber-400/75 hover:shadow-sm active:scale-[0.99] cursor-pointer'
    : 'bg-white dark:bg-slate-800/60 border-slate-200 dark:border-slate-700/80 hover:border-primary dark:hover:border-primary hover:bg-slate-50 dark:hover:bg-slate-800 hover:shadow-xs active:scale-[0.99] cursor-pointer';

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`flex items-center p-4 border rounded-xl text-left transition-all duration-200 w-full relative group focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 ${cardClasses}`}
    >
      <div
        className={`relative p-3 rounded-lg mr-4 shrink-0 transition-transform duration-200 ${
          disabled || isLoading ? '' : 'group-hover:scale-105'
        } ${iconWrapperClasses}`}
      >
        {isLoading ? (
          <div className="relative w-5 h-5 flex items-center justify-center">
            <span className="absolute inset-[-3px] rounded-full border-2 border-amber-500/25 border-t-amber-500 dark:border-amber-400/25 dark:border-t-amber-400 animate-spin" />
            <Icon className="w-3.5 h-3.5 animate-pulse" />
          </div>
        ) : (
          <Icon className="w-5 h-5" />
        )}
      </div>

      <div className="min-w-0 flex-1 pr-2">
        <h4
          className={`font-bold text-[13px] mb-0.5 truncate ${
            disabled && !isLoading
              ? 'text-slate-500 dark:text-slate-400'
              : 'text-slate-900 dark:text-slate-100'
          }`}
        >
          {title}
        </h4>
        <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
          {desc}
        </p>
      </div>

      {!disabled && !isLoading && (
        <div className="shrink-0 text-slate-300 dark:text-slate-600 group-hover:text-slate-600 dark:group-hover:text-slate-300 transition-all duration-200 group-hover:translate-x-0.5">
          {variant === 'zip' ? (
            <Download className="w-4 h-4 text-amber-500/80 dark:text-amber-400/80 group-hover:text-amber-600 dark:group-hover:text-amber-300" />
          ) : (
            <ChevronRight className="w-4 h-4" />
          )}
        </div>
      )}
    </button>
  );
};

const ExportModal: React.FC<ExportModalProps> = ({
  isOpen,
  onClose,
  onExport,
  reportName,
  masterZipOption,
  masterZipProgress = null,
  masterZipError = null
}) => {
  const { verifyAction } = useSecurityDemo();
  const isGeneratingZip = Boolean(masterZipProgress);

  const handleTriggerExport = (type: ExportFormatType) => {
    if (isGeneratingZip) return;
    verifyAction('Export Data', () => {
      void onExport(type);
    });
  };

  const showMasterZip = Boolean(masterZipOption && masterZipOption.visible !== false);
  const progressPct =
    masterZipProgress && masterZipProgress.total > 0
      ? Math.min(100, Math.round((masterZipProgress.current / masterZipProgress.total) * 100))
      : 0;

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => {
        if (!isGeneratingZip) onClose();
      }}
      title="Export Document"
      maxWidth="max-w-md"
      skipEscWarning={!isGeneratingZip}
    >
      <div className="p-6 space-y-5 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100">
        <div className="bg-slate-50 dark:bg-slate-800/70 p-4 border border-slate-200 dark:border-slate-700/80 rounded-xl">
          <p className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold tracking-widest mb-1">
            Active View
          </p>
          <p className="text-[14px] font-semibold text-slate-900 dark:text-slate-100">
            {reportName}
          </p>
        </div>

        <div className="space-y-3">
          <ExportOption
            icon={FileSpreadsheet}
            title="Microsoft Excel (.xlsx)"
            desc="Full ledger with company branding and formatting."
            onClick={() => handleTriggerExport('excel')}
            disabled={isGeneratingZip}
            variant="primary"
          />

          <ExportOption
            icon={FileText}
            title="Comma Separated (.csv)"
            desc="Raw data table for external analysis."
            onClick={() => handleTriggerExport('csv')}
            disabled={isGeneratingZip}
          />

          <ExportOption
            icon={Printer}
            title="Print / Save as PDF"
            desc="Generate a professional printable statement."
            onClick={() => handleTriggerExport('pdf')}
            disabled={isGeneratingZip}
          />

          {showMasterZip && masterZipOption && (
            <div className="pt-2 mt-2 border-t border-slate-100 dark:border-slate-800/90 space-y-3">
              <ExportOption
                icon={FolderArchive}
                title={masterZipOption.title || 'Master ZIP - PDFs of each Invoices'}
                desc={
                  !masterZipOption.enabled && masterZipOption.disabledReason
                    ? masterZipOption.disabledReason
                    : masterZipOption.description
                }
                onClick={() => handleTriggerExport('master_zip')}
                disabled={isGeneratingZip || !masterZipOption.enabled}
                variant="zip"
                isLoading={isGeneratingZip}
              />

              {masterZipProgress && (
                <div className="rounded-xl bg-slate-50 dark:bg-slate-800/85 border border-amber-200/80 dark:border-amber-500/30 p-4 space-y-3 shadow-xs">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="relative w-8 h-8 rounded-lg bg-amber-500/15 dark:bg-amber-400/15 flex items-center justify-center shrink-0">
                        <span className="absolute inset-0 rounded-lg border-2 border-amber-500/25 border-t-amber-500 dark:border-t-amber-400 animate-spin" />
                        <FolderArchive className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <p className="text-xs font-bold text-slate-900 dark:text-slate-100">
                            Building Printable PDFs
                          </p>
                          {masterZipProgress.batchCount && masterZipProgress.batchCount > 0 && (
                            <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-500/15 dark:bg-amber-400/15 text-amber-700 dark:text-amber-300 font-mono">
                              Batch {masterZipProgress.batchIndex || 1}/{masterZipProgress.batchCount}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          {masterZipProgress.current} of {masterZipProgress.total} completed ({masterZipProgress.batchSize || 5} PDFs/batch)
                        </p>
                      </div>
                    </div>
                    <span className="text-sm font-bold font-mono tabular-nums text-amber-600 dark:text-amber-400 shrink-0">
                      {progressPct}%
                    </span>
                  </div>

                  <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-700/80 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-amber-500 via-orange-500 to-amber-400 dark:from-amber-400 dark:via-amber-300 dark:to-orange-400 transition-all duration-300 ease-out relative"
                      style={{ width: `${Math.max(4, progressPct)}%` }}
                    >
                      <span className="absolute inset-0 bg-white/30 animate-pulse rounded-full" />
                    </div>
                  </div>

                  <div className="flex items-center gap-2 text-[11px] text-slate-600 dark:text-slate-300 bg-white/80 dark:bg-slate-900/60 border border-slate-200/70 dark:border-slate-700/60 rounded-lg px-2.5 py-1.5">
                    <FileText className="w-3.5 h-3.5 text-amber-500 dark:text-amber-400 shrink-0" />
                    <span className="truncate font-mono">{masterZipProgress.currentLabel}</span>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {masterZipError && (
          <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/70 text-rose-700 dark:text-rose-300 text-xs flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{masterZipError}</span>
          </div>
        )}

        <div className="pt-1 text-center">
          <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed font-medium">
            Exports include your active filters and company metadata.
          </p>
        </div>
      </div>
    </Modal>
  );
};

export default ExportModal;