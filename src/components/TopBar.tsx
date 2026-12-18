import { Upload } from 'lucide-react';

export type StudioView = 'workspace' | 'queue' | 'exports';

interface TopBarProps {
  activeView: StudioView;
  onSelectView: (view: StudioView) => void;
  onTriggerUpload: () => void;
}

const NAV_ITEMS: Array<{ id: StudioView; label: string }> = [
  { id: 'workspace', label: 'Studio Mixer' },
  { id: 'queue', label: 'Batch Queue' },
  { id: 'exports', label: 'Export Center' },
];

export function TopBar({ activeView, onSelectView, onTriggerUpload }: TopBarProps) {
  return (
    <header className="sticky top-0 z-30 h-14 glass-header px-3 sm:px-4 lg:px-6 flex items-center justify-between gap-2 md:gap-6">
      <button
        type="button"
        onClick={() => onSelectView('workspace')}
        className="flex items-center gap-2 sm:gap-2.5 text-left whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 rounded-lg"
      >
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          className="shrink-0 sm:w-[22px] sm:h-[22px]"
        >
          <rect x="2" y="9" width="2.5" height="6" rx="1.25" fill="#0B110E" opacity="0.55" />
          <rect x="6.5" y="5" width="2.5" height="14" rx="1.25" fill="#0B110E" />
          <rect x="11" y="2.5" width="2.5" height="19" rx="1.25" fill="#15803D" />
          <rect x="15.5" y="6.5" width="2.5" height="11" rx="1.25" fill="#0B110E" />
          <rect x="20" y="9.5" width="2.5" height="5" rx="1.25" fill="#0B110E" opacity="0.55" />
        </svg>
        <span className="text-[14px] sm:text-[16px] not-italic no-underline font-bold font-[Georgia] tracking-tight text-[#0B110E]">
          StemForge_by__Susovan
        </span>
      </button>

      <nav
        aria-label="Studio Navigation"
        className="hidden md:flex items-center gap-1 p-1 rounded-2xl glass-tab"
      >
        {NAV_ITEMS.map((item) => {
          const active = activeView === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectView(item.id)}
              aria-current={active ? 'page' : undefined}
              className={`relative px-3.5 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0 rounded-xl transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 ${
                active
                  ? 'bg-[#0B110E] text-white shadow-[0_6px_16px_-6px_rgba(11,17,14,0.45)]'
                  : 'text-[#182B21] hover:text-[#0B110E] hover:bg-white/40'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </nav>

      <div className="flex items-center shrink-0">
        <button
          type="button"
          onClick={onTriggerUpload}
          className="inline-flex items-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-2 rounded-xl bg-[#0B110E] hover:bg-[#192620] active:bg-black text-white text-xs sm:text-sm font-semibold whitespace-nowrap shrink-0 shadow-[0_6px_18px_-6px_rgba(11,17,14,0.45)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 focus-visible:ring-offset-2 focus-visible:ring-offset-[#E7F7EE]"
        >
          <Upload className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0 text-emerald-300" aria-hidden="true" />
          <span className="hidden sm:inline">Add Audio / Video</span>
          <span className="sm:hidden">Upload</span>
        </button>
      </div>
    </header>
  );
}
