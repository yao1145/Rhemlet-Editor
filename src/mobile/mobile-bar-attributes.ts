/** Root attributes marking an editor paired with a `MobileDocBar`. */
export function mobileBarAttributes(mobileBar: boolean): Record<string, string> {
  return mobileBar ? { 'data-mobile-bar': '' } : {};
}
