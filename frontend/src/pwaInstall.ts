// PWA install support: captures Chrome/Edge/Android's beforeinstallprompt so
// the UI can trigger the native install dialog from a button, and detects
// iOS Safari (which has no such API — users install via Share > Add to Home
// Screen) and already-installed (standalone) launches.

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let initialized = false;
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((listener) => listener());
}

export function initInstallPrompt(): void {
  if (initialized || typeof window === "undefined") return;
  initialized = true;
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    emit();
  });
  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    emit();
  });
}

export function subscribeInstall(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function canPromptInstall(): boolean {
  return deferredPrompt !== null;
}

export function isStandaloneApp(): boolean {
  if (typeof window === "undefined") return false;
  if (window.matchMedia?.("(display-mode: standalone)").matches) return true;
  const nav = navigator as Navigator & { standalone?: boolean };
  return nav.standalone === true;
}

export function isIOSDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  if (/iphone|ipad|ipod/i.test(ua)) return true;
  // iPadOS 13+ reports as macOS but has touch support.
  return /macintosh/i.test(ua) && navigator.maxTouchPoints > 1;
}

export async function promptAppInstall(): Promise<"accepted" | "dismissed" | "unavailable"> {
  if (!deferredPrompt) return "unavailable";
  const pending = deferredPrompt;
  deferredPrompt = null;
  try {
    await pending.prompt();
    const choice = await pending.userChoice;
    emit();
    return choice.outcome;
  } catch {
    emit();
    return "unavailable";
  }
}

/** True when an install affordance should be shown (not already installed). */
export function shouldShowInstall(): boolean {
  if (isStandaloneApp()) return false;
  return canPromptInstall() || isIOSDevice();
}
