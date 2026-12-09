import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Calendar } from 'lucide-react';
import {
  ddMmYyyyToIsoDate,
  ddMmYyyyToIsoDateTime,
  isoDateTimeToDdMmYyyy,
  isoDateToDdMmYyyy,
} from '../utils/dateFormat';

/**
 * DateField — dd/mm/yyyy date entry (Mahadi, 2026-12-09).
 *
 * Native <input type="date"> renders in the device locale
 * (mm/dd/yyyy on en-US phones), so the visible field is a text
 * input the user types as dd/mm/yyyy (plus HH:mm in datetime
 * mode). A calendar button still opens the native picker for
 * tap-to-choose. The value in/out stays ISO (yyyy-mm-dd, or
 * yyyy-mm-ddTHH:mm in datetime mode) — storage/APIs unchanged.
 */
export interface DateFieldProps {
  /** ISO value: yyyy-mm-dd (date) or yyyy-mm-ddTHH:mm (datetime). */
  value: string;
  onChange: (isoValue: string) => void;
  mode?: 'date' | 'datetime';
  className?: string;
  style?: CSSProperties;
  required?: boolean;
  disabled?: boolean;
  'aria-label'?: string;
  placeholder?: string;
}

export default function DateField({
  value,
  onChange,
  mode = 'date',
  className,
  style,
  required,
  disabled,
  placeholder,
  ...rest
}: DateFieldProps) {
  const toText = (iso: string): string =>
    mode === 'datetime' ? isoDateTimeToDdMmYyyy(iso) : isoDateToDdMmYyyy(iso);
  const parse = (text: string): string =>
    mode === 'datetime' ? ddMmYyyyToIsoDateTime(text) : ddMmYyyyToIsoDate(text);

  const [text, setText] = useState<string>(() => toText(value));
  const [focused, setFocused] = useState(false);
  const pickerRef = useRef<HTMLInputElement>(null);

  // Follow external value changes (form resets, preset buttons)
  // without clobbering what the user is mid-typing.
  useEffect(() => {
    if (!focused) setText(toText(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, focused, mode]);

  const handleText = (next: string) => {
    setText(next);
    if (next.trim() === '') {
      onChange('');
      return;
    }
    const iso = parse(next);
    if (iso) onChange(iso);
  };

  const handleBlur = () => {
    setFocused(false);
    // Snap back to the canonical dd/mm/yyyy of the stored value;
    // unparseable typing never reaches the parent.
    setText(toText(value));
  };

  const openPicker = () => {
    const picker = pickerRef.current;
    if (!picker) return;
    try {
      picker.showPicker();
    } catch {
      picker.focus();
      picker.click();
    }
  };

  return (
    <span
      style={{
        position: 'relative',
        display: 'inline-flex',
        alignItems: 'center',
        width: className?.includes('w-full') ? '100%' : undefined,
        ...style,
      }}
    >
      <input
        type="text"
        inputMode="numeric"
        autoComplete="off"
        className={className}
        style={{ paddingRight: 34, width: '100%' }}
        value={text}
        placeholder={placeholder ?? (mode === 'datetime' ? 'dd/mm/yyyy hh:mm' : 'dd/mm/yyyy')}
        required={required}
        disabled={disabled}
        aria-label={rest['aria-label']}
        onFocus={() => setFocused(true)}
        onBlur={handleBlur}
        onChange={e => handleText(e.target.value)}
      />
      <button
        type="button"
        aria-label="Open calendar"
        onClick={openPicker}
        disabled={disabled}
        style={{
          position: 'absolute',
          right: 6,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 26,
          height: 26,
          border: 'none',
          background: 'transparent',
          color: '#978C21',
          cursor: 'pointer',
          padding: 0,
        }}
      >
        <Calendar size={16} aria-hidden="true" />
      </button>
      <input
        ref={pickerRef}
        type={mode === 'datetime' ? 'datetime-local' : 'date'}
        value={value}
        required={required}
        tabIndex={-1}
        aria-hidden="true"
        onChange={e => {
          onChange(e.target.value);
          setText(toText(e.target.value));
        }}
        style={{
          position: 'absolute',
          right: 0,
          bottom: 0,
          width: 1,
          height: 1,
          opacity: 0,
          pointerEvents: 'none',
        }}
      />
    </span>
  );
}
