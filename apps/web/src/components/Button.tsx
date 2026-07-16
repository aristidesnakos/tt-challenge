import type { ButtonHTMLAttributes } from 'react';

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** One accent, so exactly one kind of button carries it. */
  variant?: 'primary' | 'ghost' | 'quiet';
}

export function Button({ variant = 'primary', className = '', ...rest }: Props) {
  return <button className={`btn btn--${variant} ${className}`.trim()} {...rest} />;
}
