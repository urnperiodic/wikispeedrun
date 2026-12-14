import { useEffect, useId, useRef, useState } from 'react';
import { Search, Loader2 } from 'lucide-react';
import type { SearchSuggestion } from '../shared/types';
import { getApiBaseUrl } from '../client/socket';
import { searchBrowserWikipediaTitles } from '../client/wikiBrowser';

interface WikiSearchInputProps {
  label: string;
  value: string;
  disabled?: boolean;
  standaloneMode?: boolean;
  placeholder?: string;
  onSelect: (title: string) => void;
}

export function WikiSearchInput({
  label,
  value,
  disabled = false,
  standaloneMode = false,
  placeholder = 'Search Wikipedia article…',
  onSelect,
}: WikiSearchInputProps) {
  const inputId = useId();
  const [query, setQuery] = useState(value);
  const [suggestions, setSuggestions] = useState<SearchSuggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const wrapperRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setQuery(value);
  }, [value]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    if (!open || disabled) return;
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setSuggestions([]);
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        if (standaloneMode) {
          const results = await searchBrowserWikipediaTitles(trimmed);
          setSuggestions(results);
          setActiveIndex(-1);
        } else {
          const base = getApiBaseUrl();
          const res = await fetch(`${base}/api/wiki/search?q=${encodeURIComponent(trimmed)}`, {
            signal: controller.signal,
          });
          if (res.ok) {
            const data = (await res.json()) as { suggestions?: SearchSuggestion[] };
            setSuggestions(data.suggestions || []);
            setActiveIndex(-1);
          }
        }
      } catch {
        // Ignore aborted or failed search
      } finally {
        setLoading(false);
      }
    }, 220);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, open, disabled, standaloneMode]);

  const choose = (title: string) => {
    setQuery(title);
    setOpen(false);
    setSuggestions([]);
    onSelect(title);
  };

  return (
    <div ref={wrapperRef} className="relative">
      <label htmlFor={inputId} className="block text-xs font-semibold text-[#57534E] mb-1.5">
        {label}
      </label>
      <div className="relative">
        <Search
          className="w-4 h-4 text-[#78716C] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
          aria-hidden="true"
        />
        <input
          id={inputId}
          type="text"
          value={query}
          disabled={disabled}
          placeholder={placeholder}
          autoComplete="off"
          onFocus={() => !disabled && setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (!open) return;
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActiveIndex((prev) => Math.min(prev + 1, suggestions.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActiveIndex((prev) => Math.max(prev - 1, -1));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              if (activeIndex >= 0 && suggestions[activeIndex]) {
                choose(suggestions[activeIndex].title);
              } else if (query.trim()) {
                choose(query.trim());
              }
            } else if (e.key === 'Escape') {
              setOpen(false);
            }
          }}
          className="w-full pl-9 pr-9 py-2.5 text-sm bg-white border border-[#D6D0C4] rounded-lg text-[#18181B] placeholder:text-[#A8A29E] focus:outline-none focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/15 disabled:bg-[#F3F0E8] disabled:text-[#57534E] transition-colors"
        />
        {loading && (
          <Loader2
            className="w-4 h-4 text-[#78716C] animate-spin absolute right-3 top-1/2 -translate-y-1/2"
            aria-hidden="true"
          />
        )}
      </div>

      {open && !disabled && suggestions.length > 0 && (
        <ul
          role="listbox"
          aria-label={`${label} suggestions`}
          className="absolute z-30 mt-1.5 w-full bg-white border border-[#D6D0C4] rounded-lg shadow-lg max-h-60 overflow-y-auto py-1"
        >
          {suggestions.map((item, idx) => (
            <li key={item.title} role="option" aria-selected={idx === activeIndex}>
              <button
                type="button"
                onClick={() => choose(item.title)}
                className={`w-full text-left px-3.5 py-2 text-sm transition-colors ${
                  idx === activeIndex
                    ? 'bg-[#EFF6FF] text-[#1D4ED8]'
                    : 'text-[#18181B] hover:bg-[#F8F6F1]'
                }`}
              >
                <div className="font-medium truncate">{item.title}</div>
                {item.description && (
                  <div className="text-xs text-[#78716C] truncate mt-0.5">{item.description}</div>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
