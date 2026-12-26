/** Private locale context for the editor package. */
import { createContext, useContext, type ReactNode } from 'react';
import type { EditorLocale } from '../contracts/types';

const EditorLocaleContext = createContext<EditorLocale>('en');

export const EditorLocaleProvider = ({ locale, children }: { locale: EditorLocale; children: ReactNode }) => (
  <EditorLocaleContext.Provider value={locale}>{children}</EditorLocaleContext.Provider>
);

export const useEditorLocale = (): EditorLocale => useContext(EditorLocaleContext);
