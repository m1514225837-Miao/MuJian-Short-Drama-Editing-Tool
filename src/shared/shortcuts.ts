export interface KeyboardShortcutLike {
  key?: string;
  code?: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  keyCode?: number;
}

/**
 * Returns true while an IME (Chinese/Japanese/Korean input method) is actively
 * composing text, where global/workbench shortcuts must yield to the IME (DESK-012).
 */
export function isComposingEvent(
  e: Pick<KeyboardShortcutLike, 'isComposing' | 'keyCode' | 'key'>
): boolean {
  return Boolean(e.isComposing) || e.keyCode === 229 || e.key === 'Process';
}

/**
 * Platform-strict primary command modifier (DESK-012):
 * - macOS (`darwin`): Cmd (`metaKey`) ONLY — prevents Ctrl+I/C/V/D misfires
 * - Windows / Linux: Ctrl (`ctrlKey`) ONLY — prevents Win/Super key misfires
 */
export function isPrimaryMod(
  e: Pick<KeyboardShortcutLike, 'metaKey' | 'ctrlKey'>,
  platform: string = 'darwin'
): boolean {
  if (platform === 'darwin') {
    return Boolean(e.metaKey) && !e.ctrlKey;
  }
  return Boolean(e.ctrlKey) && !e.metaKey;
}

/**
 * Matches a physical key via `KeyboardEvent.code` so shortcuts remain reliable
 * when Chinese IME is active (where `event.key` turns into `'Process'` or full-width
 * punctuation like `'【'`/`'】'`), with fallback to `event.key` for synthetic events (DESK-012).
 */
export function matchPhysicalKey(
  e: Pick<KeyboardShortcutLike, 'code' | 'key'>,
  expectedCode: string,
  fallbackKeys?: string[]
): boolean {
  if (e.code) {
    return e.code === expectedCode;
  }
  if (!e.key) return false;
  const lower = e.key.toLowerCase();
  if (fallbackKeys && fallbackKeys.some((k) => k.toLowerCase() === lower)) {
    return true;
  }
  if (expectedCode.startsWith('Key') && expectedCode.length === 4) {
    return lower === expectedCode[3].toLowerCase();
  }
  return false;
}

/**
 * Detects whether keyboard focus is inside an editable element or form control (DESK-012).
 * - `includeFormControls = true` (default): protects INPUT (all types including checkbox/range),
 *   TEXTAREA, SELECT, and contentEditable from single-key / Backspace / Delete hijacking.
 * - `includeFormControls = false`: restricts to text-input fields for native text Undo/Redo routing.
 */
export function isEditableKeyboardTarget(
  el: unknown,
  options?: { includeFormControls?: boolean }
): boolean {
  if (!el || typeof el !== 'object') return false;
  const node = el as {
    isContentEditable?: boolean;
    tagName?: string;
    type?: string;
  };
  if (node.isContentEditable) return true;
  const tag = String(node.tagName ?? '').toUpperCase();
  if (tag === 'TEXTAREA') return true;
  const includeFormControls = options?.includeFormControls ?? true;
  if (tag === 'SELECT') return includeFormControls;
  if (tag === 'INPUT') {
    if (includeFormControls) return true;
    const type = String(node.type || 'text').toLowerCase();
    return !['range', 'checkbox', 'radio', 'color', 'button', 'submit', 'reset', 'file'].includes(
      type
    );
  }
  return false;
}
