// Forked from Motion Primitives Toolbar Dynamic (github.com/ibelick/motion-primitives, MIT), adapted to a controlled search field that stays open while it holds a query, collapses on Escape or an empty outside click, and moves focus between its button and its field.
import { ArrowLeftIcon, SearchIcon, XIcon } from '@primer/octicons-react';
import { motion, useReducedMotion } from 'motion/react';
import { useEffect, useRef, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { HoverHighlight } from './HoverHighlight.tsx';

const SPRING = { type: 'spring', bounce: 0.1, duration: 0.25 } as const;
const STILL = { duration: 0 } as const;

export interface ExpandingSearchProps {
  /** The field's label, and the Search button's accessible name. */
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  placeholder?: string;
  /** How wide the open field grows, at most the room it has. */
  openWidth?: string;
  className?: string;
  /** More of the field's own attributes; an onChange here replaces the one that calls onValueChange. */
  inputProps?: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'type' | 'aria-label' | 'placeholder'>;
  /** What the search is limited to, shown as a label before the text; it holds the field open and takes the focus when it appears. Its button, Backspace in an empty field and closing the search remove it. */
  scope?: { label: string; onRemove: () => void };
  /** Told when a press or the focus moves out of the search. */
  onLeave?: () => void;
  /** Told when Escape or the Close button closes the search, after its text and its scope are gone. */
  onClose?: () => void;
  /** What shows below the field, such as its results; clicks on it are not outside clicks. */
  children?: ReactNode;
}

export const searchButtonName = (label: string) => (/^search\b/i.test(label) ? label : `Search: ${label}`);

export function ExpandingSearch({ label, value, onValueChange, placeholder, openWidth = '19rem', className, inputProps, scope, onLeave, onClose, children }: ExpandingSearchProps) {
  const [expanded, setExpanded] = useState(false);
  const open = expanded || value !== '' || scope !== undefined;
  const calm = useReducedMotion();
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const focusNext = useRef<'field' | 'button' | null>(null);
  const valueRef = useRef(value);
  valueRef.current = value;
  const leaveRef = useRef(onLeave);
  leaveRef.current = onLeave;

  useEffect(() => {
    const target = focusNext.current === 'field' ? field.current : focusNext.current === 'button' ? button.current : null;
    if (!target) return;
    focusNext.current = null;
    target.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (box.current?.contains(e.target as Node)) return;
      leaveRef.current?.();
      if (valueRef.current !== '') return;
      setExpanded(false);
      setTimeout(() => {
        if (!document.activeElement || document.activeElement === document.body) button.current?.focus();
      }, 0);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  const scopeLabel = scope?.label;
  useEffect(() => {
    if (scopeLabel !== undefined) field.current?.focus();
  }, [scopeLabel]);

  const removeScope = () => {
    field.current?.focus();
    scope?.onRemove();
  };

  const expand = () => {
    focusNext.current = 'field';
    setExpanded(true);
  };

  const collapse = () => {
    focusNext.current = 'button';
    setExpanded(false);
    if (value !== '') onValueChange('');
    scope?.onRemove();
    onClose?.();
  };

  return (
    <div
      ref={box}
      role="search"
      data-tour={`search-${label}`}
      data-open={open}
      className={`tmb-search-slot ${className ?? ''}`}
      onBlur={(e) => {
        if (e.relatedTarget !== null && !e.currentTarget.contains(e.relatedTarget)) onLeave?.();
      }}
    >
      <motion.div className="tmb-search" data-hover-highlight-host="rows" initial={false} animate={{ width: open ? openWidth : 'auto' }} transition={calm ? STILL : SPRING}>
        {open ? (
          <>
            <button type="button" className="tmb-search-back" data-hover-highlight-row="" aria-label="Close search" onClick={collapse}>
              <ArrowLeftIcon size={16} aria-hidden="true" />
            </button>
            {scope === undefined ? null : (
              <span data-search-scope className="tmb-search-scope">
                <span title={scope.label}>{scope.label}</span>
                <button type="button" data-hover-highlight-row="" aria-label={`Remove “${scope.label}” from the search`} onClick={removeScope}>
                  <XIcon size={12} aria-hidden="true" />
                </button>
              </span>
            )}
            <input
              ref={field}
              type="search"
              aria-label={label}
              placeholder={placeholder}
              value={value}
              onChange={(e) => onValueChange(e.target.value)}
              {...inputProps}
              onFocus={(e) => {
                inputProps?.onFocus?.(e);
                setExpanded(true);
              }}
              onKeyDown={(e) => {
                inputProps?.onKeyDown?.(e);
                if (e.key === 'Backspace' && value === '' && scope !== undefined) removeScope();
                if (e.key !== 'Escape' || e.defaultPrevented) return;
                e.preventDefault();
                e.stopPropagation();
                collapse();
              }}
            />
          </>
        ) : (
          <button ref={button} type="button" className="tmb-search-trigger" data-hover-highlight-row="" aria-label={searchButtonName(label)} aria-expanded={false} onClick={expand}>
            <SearchIcon size={16} aria-hidden="true" />
            <span>Search</span>
          </button>
        )}
        <HoverHighlight />
      </motion.div>
      {children}
    </div>
  );
}
