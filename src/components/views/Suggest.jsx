import { useState, useRef, useLayoutEffect, useEffect } from 'react'
import styles from './Ops.module.css'
import { matchSuggestions } from '../../opsSuggest.js'

// A typed field that offers what was typed in it before. Type the first letters
// and the matching earlier values drop down; click one, or pick it with the
// arrow keys and Enter. Typing something new is always allowed.
//
//   options    — the earlier values (strings; a value may have several lines)
//   value + onChange(text)   — a field the screen holds (forms)
//   defaultValue + onBlur(e) — a field saved when it is left (table cells)
//   multiline  — a textarea instead of an input
// Any other prop (className, placeholder, rows, title…) goes to the field itself.
export default function Suggest({ options, value, defaultValue, onChange, onBlur, onKeyDown, multiline = false, ...rest }) {
  const held = value !== undefined
  const [own, setOwn] = useState(defaultValue ?? '')
  const text = held ? (value ?? '') : own
  const [open, setOpen] = useState(false)
  const [hi, setHi] = useState(-1)
  const [box, setBox] = useState(null)
  const ref = useRef(null)

  const matches = open ? matchSuggestions(text, options) : []
  const showing = open && matches.length > 0

  // The list is placed on the page, not inside the table, so a scrolling table never
  // cuts it; it follows the field when the page scrolls or the window changes size
  function place() {
    if (!ref.current) return
    const r = ref.current.getBoundingClientRect()
    const below = window.innerHeight - r.bottom
    const up = below < 240 && r.top > below
    setBox({
      left: Math.max(8, Math.min(r.left, window.innerWidth - Math.max(r.width, 260) - 8)),
      width: Math.max(r.width, 260),
      ...(up ? { bottom: window.innerHeight - r.top + 4 } : { top: r.bottom + 4 }),
      maxHeight: Math.max(120, Math.min(280, (up ? r.top : below) - 12)),
    })
  }
  useLayoutEffect(() => { if (showing) place(); else setBox(null) }, [showing, text, matches.length]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!showing) return
    const move = e => { if (!(e.target instanceof Element) || !e.target.closest('[data-suggest-list]')) place() }
    window.addEventListener('scroll', move, true)
    window.addEventListener('resize', move)
    return () => { window.removeEventListener('scroll', move, true); window.removeEventListener('resize', move) }
  }, [showing])

  function put(v) { if (held) onChange?.(v); else setOwn(v) }
  function pick(v) {
    put(v); setOpen(false); setHi(-1)
    // a table cell is saved when it is left: choosing a value finishes the cell
    if (!held) setTimeout(() => ref.current?.blur(), 0)
  }

  function keyDown(e) {
    if (showing) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setHi(h => Math.min(h + 1, matches.length - 1)); return }
      if (e.key === 'ArrowUp') { e.preventDefault(); setHi(h => Math.max(h - 1, -1)); return }
      if (e.key === 'Enter' && hi >= 0) { e.preventDefault(); pick(matches[hi]); return }
      if (e.key === 'Tab' && hi >= 0) pick(matches[hi])
      if (e.key === 'Escape') { e.preventDefault(); setOpen(false); setHi(-1); return }
    }
    onKeyDown?.(e)
  }

  const Field = multiline ? 'textarea' : 'input'
  return (
    <>
      <Field
        {...rest}
        ref={ref}
        value={text}
        autoComplete="off"
        onChange={e => { put(e.target.value); setOpen(true); setHi(-1) }}
        onBlur={e => { setOpen(false); setHi(-1); onBlur?.(e) }}
        onKeyDown={keyDown}
      />
      {showing && box && (
        <div className={styles.suggest} data-suggest-list style={box} role="listbox">
          {matches.map((m, i) => {
            const lines = String(m).split('\n').map(l => l.trim()).filter(Boolean)
            return (
              <div
                key={m}
                role="option"
                aria-selected={i === hi}
                className={`${styles.suggestItem} ${i === hi ? styles.suggestItemOn : ''}`}
                onMouseDown={e => { e.preventDefault(); pick(m) }}
                onMouseEnter={() => setHi(i)}
              >
                <div className={styles.suggestMain}>{lines[0]}</div>
                {lines.length > 1 && <div className={styles.suggestSub}>{lines.slice(1).join(' · ')}</div>}
              </div>
            )
          })}
        </div>
      )}
    </>
  )
}
