import type { RefObject } from 'react';
import type { EditorViewMode } from '../contracts/types';
import { useNarrowEditor } from './use-narrow-editor';

/** Falls back from split to edit when the editor frame is narrow. */
export function useCompactView(
  frame: RefObject<HTMLElement | null>,
  requested: EditorViewMode,
): { view: EditorViewMode; allowSplit: boolean } {
  const narrow = useNarrowEditor(frame);
  return { view: narrow && requested === 'split' ? 'edit' : requested, allowSplit: !narrow };
}
