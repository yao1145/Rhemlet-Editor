import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, ReactNode, RefObject } from 'react';

/** Props the shared toolbar passes to the compact overflow menu. */
export interface CompactToolbarOverflowProps {
  menuId: string;
  /** Panel ref the toolbar keeps for Escape focus and keyboard navigation. */
  menuRef: RefObject<HTMLDivElement | null>;
  open: boolean;
  placement: CSSProperties | null;
  tabStop?: boolean;
  onFocus?(): void;
  onToggle(): void;
  onKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>): void;
  disabled: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onUndo(): void;
  onRedo(): void;
  showExport: boolean;
  onExport(): void;
  status?: ReactNode;
}

/** Narrow-screen presentation the mobile layer supplies to the shared toolbar. */
export interface CompactToolbarChrome {
  headingContent(label: string, level: number): ReactNode;
  componentsContent(): ReactNode;
  overflow(props: CompactToolbarOverflowProps): ReactNode;
  trackMenuPlacement(menu: string | null, trigger: HTMLElement | null, apply: (placement: CSSProperties | null) => void): () => void;
}
