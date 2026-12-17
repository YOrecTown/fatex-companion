export function raiseWindow(element) {
  const api = globalThis.foundry?.applications?.api?.ApplicationV2;
  if (!element?.isConnected || !Number.isFinite(api?._maxZ)) return;
  if (Number(element.style.zIndex) === api._maxZ && !globalThis.ui?.activeWindow) return;
  element.style.zIndex = String(++api._maxZ);
  if (globalThis.ui) ui.activeWindow = null;
}
export const bindWindow = element => element.addEventListener('pointerdown', () => raiseWindow(element), true);
