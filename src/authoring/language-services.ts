import * as authoring from '@rhemlet/engine/authoring';

// Direct namespace properties let consumer bundlers discard unrelated services.
// A native ESM host with an older authoring namespace still sees the fallback.
export const localSignatureAt = typeof authoring.localSignatureAt === 'function'
  ? authoring.localSignatureAt : (()=>undefined);
export const localQuickFixForDiagnostic = typeof authoring.localQuickFixForDiagnostic === 'function'
  ? authoring.localQuickFixForDiagnostic : (()=>undefined);
