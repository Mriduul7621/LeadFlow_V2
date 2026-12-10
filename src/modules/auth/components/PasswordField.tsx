import React from 'react';
import { Eye, EyeOff } from 'lucide-react';

/**
 * PasswordField — the ONE regular password input (Mahadi,
 * 2026-12-10: PIN box removed everywhere). A normal password
 * field with a show/hide eye; used on login, forced change,
 * change password and forgot. Styling comes from the caller's
 * inputClassName so each screen keeps its existing look.
 */
export interface PasswordFieldProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'> {
  inputClassName?: string;
  /** Extra right padding so text never runs under the eye. */
  eyeInsetClassName?: string;
}

const PasswordField = React.forwardRef<HTMLInputElement, PasswordFieldProps>(
  function PasswordField({ inputClassName, eyeInsetClassName, style, ...rest }, ref) {
    const [visible, setVisible] = React.useState(false);
    return (
      <span style={{ position: 'relative', display: 'block' }}>
        <input
          ref={ref}
          {...rest}
          type={visible ? 'text' : 'password'}
          className={inputClassName}
          style={{ paddingRight: 44, ...style }}
        />
        <button
          type="button"
          aria-label={visible ? 'Hide password' : 'Show password'}
          aria-pressed={visible}
          onClick={() => setVisible(v => !v)}
          className={eyeInsetClassName}
          style={{
            position: 'absolute',
            right: 6,
            top: '50%',
            transform: 'translateY(-50%)',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 36,
            height: 36,
            border: 'none',
            background: 'transparent',
            color: '#8a8378',
            cursor: 'pointer',
            padding: 0,
          }}
        >
          {visible ? <EyeOff size={18} /> : <Eye size={18} />}
        </button>
      </span>
    );
  }
);

export default PasswordField;
