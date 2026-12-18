import { useState } from 'react';
import { createPortal } from 'react-dom';
import { MonitorDown, Smartphone, WifiOff, X } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  compact?: boolean;
}

export function PWAInstallButton({ compact = false }: PWAInstallButtonProps) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  const handleClick = async () => {
    if (isInstallable) {
      const accepted = await install();
      if (!accepted) {
        setShowGuide(true);
      }
      return;
    }
    setShowGuide(true);
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        className={
          compact
            ? 'w-full inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-xl glass-button text-[#0B110E] text-xs font-semibold whitespace-nowrap transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700'
            : 'inline-flex items-center gap-2 px-4 py-2.5 rounded-xl glass-button text-[#0B110E] text-sm font-semibold whitespace-nowrap shrink-0 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700'
        }
      >
        <MonitorDown className="w-4 h-4 text-emerald-800 shrink-0" aria-hidden="true" />
        <span>{isInstallable ? 'Install App Now' : 'Install App (Android & PC)'}</span>
      </button>

      {showGuide &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="pwa-install-title"
            className="fixed inset-0 z-50 flex items-center justify-center bg-[#0B110E]/35 backdrop-blur-sm p-4"
            onClick={() => setShowGuide(false)}
          >
            <div
              className="w-full max-w-md rounded-3xl bg-white/78 backdrop-blur-2xl border border-white/90 shadow-[inset_0_2px_3px_rgba(255,255,255,0.95),0_28px_60px_-16px_rgba(11,17,14,0.35)] p-6 text-left"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h3 id="pwa-install-title" className="text-lg font-semibold text-[#0B110E]">
                    Install StemForge_by__Susovan
                  </h3>
                  <p className="mt-1 text-xs text-[#253B30] leading-relaxed">
                    Install directly as a standalone app on Android, Windows, macOS, or iPhone—no
                    external APK or EXE download required.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowGuide(false)}
                  aria-label="Close install instructions"
                  className="p-1.5 rounded-lg text-[#253B30] hover:text-[#0B110E] hover:bg-white/60 transition-colors"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>

              <div className="mt-5 space-y-3">
                <div className="rounded-2xl glass-inset p-3.5">
                  <div className="flex items-center gap-2 text-xs font-semibold text-[#0B110E]">
                    <Smartphone className="w-4 h-4 text-emerald-800 shrink-0" aria-hidden="true" />
                    <span>{isIOS ? 'iPhone / iPad (Safari)' : 'Android (Chrome)'}</span>
                  </div>
                  <p className="mt-1.5 text-xs text-[#253B30] leading-relaxed">
                    {isIOS
                      ? 'Tap the Share icon in Safari, then choose Add to Home Screen.'
                      : 'Open the published website in Chrome, tap the menu (⋮), and tap Install App or Add to Home Screen.'}
                  </p>
                </div>

                <div className="rounded-2xl glass-inset p-3.5">
                  <div className="flex items-center gap-2 text-xs font-semibold text-[#0B110E]">
                    <MonitorDown className="w-4 h-4 text-emerald-800 shrink-0" aria-hidden="true" />
                    <span>Windows & macOS (Chrome / Edge)</span>
                  </div>
                  <p className="mt-1.5 text-xs text-[#253B30] leading-relaxed">
                    Open the published URL in Chrome or Edge and click the Install icon in the
                    address bar to launch StemForge_by__Susovan as its own desktop window with a
                    Start Menu / Desktop shortcut.
                  </p>
                </div>
              </div>

              <div className="mt-5 flex items-center justify-end gap-2">
                {isInstallable && (
                  <button
                    type="button"
                    onClick={async () => {
                      await install();
                      setShowGuide(false);
                    }}
                    className="px-4 py-2 rounded-xl bg-[#0B110E] hover:bg-[#192620] text-white text-xs font-semibold transition-colors"
                  >
                    Install Now
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowGuide(false)}
                  className="px-4 py-2 rounded-xl bg-[#0B110E] hover:bg-[#192620] text-white text-xs font-semibold transition-colors"
                >
                  Got it
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}

export function OfflineIndicator() {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      role="status"
      className="fixed bottom-4 left-4 z-50 flex items-center gap-2 rounded-xl bg-[#0B110E] px-3.5 py-2 text-xs font-medium text-white shadow-lg"
    >
      <WifiOff className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
      <span>Offline Mode — reconnect to run neural separation</span>
    </div>
  );
}
