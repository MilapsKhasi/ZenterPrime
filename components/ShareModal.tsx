import React, { useEffect, useRef, useState } from 'react';
import {
  Share2,
  MessageCircle,
  Phone,
  Copy,
  Check,
  Download,
  ExternalLink,
  AlertCircle,
  Loader2,
  Save,
  FileText,
  RefreshCw,
  Send
} from 'lucide-react';
import Modal from './Modal';
import {
  buildWhatsAppShareUrl,
  formatWhatsAppDisplayPhone,
  lookupPartyContact,
  normalizeWhatsAppDigits
} from '../utils/whatsappShare';
import {
  canNativeShareFile,
  downloadPdfFile,
  formatFileSize
} from '../utils/sharePdfGenerator';
import { getActiveCompanyId } from '../utils/helpers';
import { supabase } from '../lib/supabase';

export interface ShareModalPayload {
  title: string;
  documentType: string;
  partyName: string;
  partyPhone?: string | null;
  partyId?: string | number | null;
  defaultMessage: string;
  generatePdfFile?: () => Promise<File>;
  onDownloadPdf?: () => Promise<void> | void;
}

interface ShareModalProps {
  isOpen: boolean;
  onClose: () => void;
  payload: ShareModalPayload | null;
}

const ShareModal: React.FC<ShareModalProps> = ({ isOpen, onClose, payload }) => {
  const [phone, setPhone] = useState('');
  const [resolvedPartyId, setResolvedPartyId] = useState<string | number | null>(null);
  const [message, setMessage] = useState('');
  const [copied, setCopied] = useState(false);
  const [lookingUpPhone, setLookingUpPhone] = useState(false);
  const [savingPhone, setSavingPhone] = useState(false);
  const [phoneSavedNotice, setPhoneSavedNotice] = useState(false);

  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [pdfLoading, setPdfLoading] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [pdfDownloaded, setPdfDownloaded] = useState(false);
  const [autoDownloadOnWhatsApp, setAutoDownloadOnWhatsApp] = useState(true);
  const [nativeSharing, setNativeSharing] = useState(false);
  const [nativeShareNotice, setNativeShareNotice] = useState<string | null>(null);

  const pendingAutoDownloadRef = useRef(false);
  const activeRunIdRef = useRef(0);
  const lastSessionKeyRef = useRef<string | null>(null);

  const preparePdfAttachment = async (generator?: () => Promise<File>) => {
    if (!generator) return;
    const runId = ++activeRunIdRef.current;
    setPdfLoading(true);
    setPdfError(null);
    setPdfFile(null);

    try {
      const file = await generator();
      if (activeRunIdRef.current !== runId) return;
      setPdfFile(file);
      if (pendingAutoDownloadRef.current) {
        pendingAutoDownloadRef.current = false;
        downloadPdfFile(file);
        setPdfDownloaded(true);
      }
    } catch (err) {
      if (activeRunIdRef.current !== runId) return;
      console.warn('Could not prepare PDF attachment:', err);
      setPdfError('Could not attach PDF automatically. You can retry below.');
      pendingAutoDownloadRef.current = false;
    } finally {
      if (activeRunIdRef.current === runId) {
        setPdfLoading(false);
      }
    }
  };

  useEffect(() => {
    if (!isOpen || !payload) {
      lastSessionKeyRef.current = null;
      activeRunIdRef.current += 1;
      pendingAutoDownloadRef.current = false;
      return;
    }

    const sessionKey = `${payload.documentType}::${payload.title}::${payload.partyName}`;
    if (lastSessionKeyRef.current === sessionKey) {
      return;
    }
    lastSessionKeyRef.current = sessionKey;

    setCopied(false);
    setPhoneSavedNotice(false);
    setPdfDownloaded(false);
    setNativeShareNotice(null);
    setAutoDownloadOnWhatsApp(true);
    pendingAutoDownloadRef.current = false;
    setMessage(payload.defaultMessage || '');
    setResolvedPartyId(payload.partyId ?? null);

    const initialPhone = (payload.partyPhone || '').trim();
    setPhone(initialPhone);

    if (!initialPhone && payload.partyName) {
      const cid = getActiveCompanyId();
      if (cid) {
        setLookingUpPhone(true);
        lookupPartyContact(cid, payload.partyName)
          .then((contact) => {
            if (contact) {
              if (contact.id && !payload.partyId) {
                setResolvedPartyId(contact.id);
              }
              if (contact.phone) {
                setPhone(contact.phone.trim());
              }
            }
          })
          .finally(() => setLookingUpPhone(false));
      }
    }

    if (payload.generatePdfFile) {
      preparePdfAttachment(payload.generatePdfFile);
    } else {
      setPdfFile(null);
      setPdfLoading(false);
      setPdfError(null);
    }
  }, [isOpen, payload]);

  if (!isOpen || !payload) return null;

  const normalizedDigits = normalizeWhatsAppDigits(phone);
  const whatsappUrl = buildWhatsAppShareUrl(phone, message);
  const displayPhone = formatWhatsAppDisplayPhone(phone);
  const initialPhoneTrimmed = (payload.partyPhone || '').trim();
  const canSavePhoneToParty =
    Boolean(normalizedDigits) &&
    phone.trim() !== initialPhoneTrimmed &&
    Boolean(payload.partyName?.trim());
  const supportsFileShare = canNativeShareFile(pdfFile);
  const hasPdfCapability = Boolean(payload.generatePdfFile || payload.onDownloadPdf);

  const handleCopyMessage = async () => {
    try {
      await navigator.clipboard.writeText(message);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard API unavailable
    }
  };

  const handleSavePhoneToParty = async () => {
    const cid = getActiveCompanyId();
    if (!cid || !phone.trim() || savingPhone) return;
    setSavingPhone(true);
    try {
      if (resolvedPartyId) {
        await supabase
          .from('vendors')
          .update({ phone: phone.trim() })
          .eq('id', resolvedPartyId)
          .eq('company_id', cid);
      } else if (payload.partyName?.trim()) {
        const contact = await lookupPartyContact(cid, payload.partyName);
        if (contact?.id) {
          setResolvedPartyId(contact.id);
          await supabase
            .from('vendors')
            .update({ phone: phone.trim() })
            .eq('id', contact.id)
            .eq('company_id', cid);
        }
      }
      setPhoneSavedNotice(true);
      window.dispatchEvent(new Event('appSettingsChanged'));
      window.setTimeout(() => setPhoneSavedNotice(false), 2500);
    } catch (err) {
      console.warn('Could not save phone number to party:', err);
    } finally {
      setSavingPhone(false);
    }
  };

  const handleDownloadPdfClick = async () => {
    if (pdfFile) {
      downloadPdfFile(pdfFile);
      setPdfDownloaded(true);
      return;
    }
    if (payload.onDownloadPdf) {
      setPdfLoading(true);
      try {
        await payload.onDownloadPdf();
        setPdfDownloaded(true);
      } finally {
        setPdfLoading(false);
      }
      return;
    }
    if (payload.generatePdfFile && !pdfLoading) {
      pendingAutoDownloadRef.current = true;
      await preparePdfAttachment(payload.generatePdfFile);
    }
  };

  const handleWhatsAppShareClick = () => {
    if (!autoDownloadOnWhatsApp) return;
    if (pdfFile) {
      downloadPdfFile(pdfFile);
      setPdfDownloaded(true);
    } else if (pdfLoading) {
      pendingAutoDownloadRef.current = true;
    } else if (payload.onDownloadPdf) {
      Promise.resolve(payload.onDownloadPdf()).then(() => setPdfDownloaded(true));
    }
  };

  const handleNativeFileShare = async () => {
    if (!pdfFile || nativeSharing) return;
    setNativeSharing(true);
    setNativeShareNotice(null);
    try {
      await navigator.share({
        title: payload.title,
        text: message,
        files: [pdfFile]
      });
      setNativeShareNotice(`Shared ${pdfFile.name} successfully.`);
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        console.warn('Native PDF share unavailable:', err);
        setNativeShareNotice('Direct share unavailable in this browser window. Use Share on WhatsApp below.');
      }
    } finally {
      setNativeSharing(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={payload.title || 'Share Document'}
      maxWidth="max-w-lg"
      skipEscWarning
    >
      <div className="p-6 space-y-4 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100">
        {/* Recipient & Phone Card */}
        <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700/80 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400 dark:text-slate-500">
                {payload.documentType} Recipient
              </p>
              <p className="text-sm font-bold text-slate-900 dark:text-white uppercase truncate">
                {payload.partyName || 'Selected Party'}
              </p>
            </div>
            <span className="shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-semibold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border border-emerald-200/70 dark:border-emerald-800/60">
              <Share2 className="w-3 h-3" />
              WhatsApp Share
            </span>
          </div>

          <div className="space-y-1.5">
            <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
              Party Phone / WhatsApp Number
            </label>
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Phone className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => {
                    setPhone(e.target.value);
                    setPhoneSavedNotice(false);
                  }}
                  placeholder={lookingUpPhone ? 'Fetching party phone...' : 'e.g. +91 9876543210'}
                  className="w-full h-10 pl-9 pr-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono text-slate-900 dark:text-white outline-none focus:border-primary focus:ring-1 focus:ring-primary"
                />
              </div>

              {canSavePhoneToParty && (
                <button
                  type="button"
                  onClick={handleSavePhoneToParty}
                  disabled={savingPhone}
                  className="h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 shrink-0 transition-colors cursor-pointer disabled:opacity-50"
                  title="Save this phone number to the party profile"
                >
                  {savingPhone ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Save className="w-3.5 h-3.5 text-primary" />
                  )}
                  <span>Save</span>
                </button>
              )}
            </div>

            {phoneSavedNotice && (
              <p className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium flex items-center gap-1">
                <Check className="w-3 h-3" /> Phone number saved to party profile.
              </p>
            )}

            {!lookingUpPhone && !normalizedDigits && (
              <p className="text-[11px] text-amber-600 dark:text-amber-400 flex items-center gap-1.5">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span>Enter a valid phone number (e.g. 10 digits or with country code) to share on WhatsApp.</span>
              </p>
            )}
          </div>
        </div>

        {/* Attached PDF Card */}
        {hasPdfCapability && (
          <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-700/80 bg-white dark:bg-slate-800/40 space-y-2.5">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div
                  className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 border ${
                    pdfError
                      ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400'
                      : pdfFile
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-600 dark:text-emerald-400'
                      : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-primary'
                  }`}
                >
                  {pdfLoading ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <FileText className="w-4 h-4" />
                  )}
                </div>

                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                      {pdfLoading
                        ? `Preparing ${payload.documentType} PDF...`
                        : pdfFile
                        ? pdfFile.name
                        : pdfError
                        ? 'PDF Attachment Failed'
                        : `${payload.documentType} PDF`}
                    </p>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                    {pdfLoading
                      ? 'Rendering A4 PDF with your selected invoice theme'
                      : pdfFile
                      ? `PDF Attached (${formatFileSize(pdfFile.size)}) • ${pdfDownloaded ? 'Saved to Downloads' : 'Ready to share'}`
                      : pdfError || 'Click Download to save PDF'}
                  </p>
                </div>
              </div>

              {pdfError && payload.generatePdfFile ? (
                <button
                  type="button"
                  onClick={() => preparePdfAttachment(payload.generatePdfFile)}
                  className="shrink-0 h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>Retry</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleDownloadPdfClick}
                  disabled={pdfLoading && !pdfFile}
                  className="shrink-0 h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  title="Download attached PDF"
                >
                  {pdfDownloaded ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-500" />
                      <span className="text-emerald-600 dark:text-emerald-400">Saved</span>
                    </>
                  ) : (
                    <>
                      <Download className="w-3.5 h-3.5 text-primary" />
                      <span>Download</span>
                    </>
                  )}
                </button>
              )}
            </div>

            {!pdfError && (
              <label className="flex items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={autoDownloadOnWhatsApp}
                  onChange={(e) => setAutoDownloadOnWhatsApp(e.target.checked)}
                  className="w-3.5 h-3.5 rounded border-slate-300 dark:border-slate-600 text-emerald-600 focus:ring-emerald-500"
                />
                <span>Auto-download PDF when opening WhatsApp so you can drop it into the chat</span>
              </label>
            )}
          </div>
        )}

        {/* Message Preview */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
              WhatsApp Message Preview
            </label>
            <button
              type="button"
              onClick={handleCopyMessage}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-500 dark:text-slate-400 hover:text-primary dark:hover:text-primary transition-colors cursor-pointer"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                  <span className="text-emerald-600 dark:text-emerald-400">Copied</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copy Text</span>
                </>
              )}
            </button>
          </div>
          <textarea
            rows={6}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            className="w-full p-3 rounded-xl border border-slate-200 dark:border-slate-700/80 bg-slate-50/70 dark:bg-slate-800/50 text-xs font-sans text-slate-800 dark:text-slate-200 leading-relaxed outline-none focus:border-primary focus:ring-1 focus:ring-primary resize-none"
          />
        </div>

        {/* Share Channels */}
        <div className="space-y-2.5 pt-1">
          {supportsFileShare && pdfFile && (
            <button
              type="button"
              onClick={handleNativeFileShare}
              disabled={nativeSharing}
              className="w-full flex items-center justify-between p-3.5 rounded-xl bg-primary hover:bg-primary-dark text-white shadow-sm transition-all cursor-pointer disabled:opacity-60"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded-lg bg-white/15 flex items-center justify-center shrink-0">
                  {nativeSharing ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Send className="w-4 h-4" />
                  )}
                </div>
                <div className="min-w-0 text-left">
                  <p className="text-xs font-bold leading-tight">Send PDF + Message via Share Sheet</p>
                  <p className="text-[11px] text-white/80 truncate mt-0.5">
                    Attaches {pdfFile.name} directly in supported apps like WhatsApp
                  </p>
                </div>
              </div>
              <Share2 className="w-4 h-4 shrink-0 opacity-85" />
            </button>
          )}

          {nativeShareNotice && (
            <p className="text-[11px] text-slate-600 dark:text-slate-300 px-1">{nativeShareNotice}</p>
          )}

          {whatsappUrl ? (
            <a
              href={whatsappUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={handleWhatsAppShareClick}
              className="w-full flex items-center justify-between p-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 dark:bg-emerald-600 dark:hover:bg-emerald-500 text-white shadow-sm transition-all cursor-pointer group"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-lg bg-white/15 flex items-center justify-center shrink-0">
                  <MessageCircle className="w-5 h-5" />
                </div>
                <div className="min-w-0 text-left">
                  <p className="text-sm font-bold leading-tight">
                    {hasPdfCapability ? 'Share on WhatsApp (with PDF)' : 'Share on WhatsApp'}
                  </p>
                  <p className="text-[11px] text-emerald-100 truncate mt-0.5 font-mono">
                    {autoDownloadOnWhatsApp && hasPdfCapability
                      ? `Send to ${displayPhone} • PDF attached`
                      : `Send directly to ${displayPhone}`}
                  </p>
                </div>
              </div>
              <ExternalLink className="w-4 h-4 shrink-0 opacity-85 group-hover:translate-x-0.5 transition-transform" />
            </a>
          ) : (
            <div className="w-full flex items-center justify-between p-4 rounded-xl bg-slate-100 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-slate-400 dark:text-slate-500 cursor-not-allowed">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg bg-slate-200/70 dark:bg-slate-700/60 flex items-center justify-center shrink-0">
                  <MessageCircle className="w-5 h-5" />
                </div>
                <div>
                  <p className="text-sm font-bold leading-tight">Share on WhatsApp</p>
                  <p className="text-[11px] mt-0.5">Add party phone number above to enable</p>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
};

export default ShareModal;
