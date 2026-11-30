import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import { ScreenOrientation } from '@capacitor/screen-orientation';
import { StatusBar, Style } from '@capacitor/status-bar';
import { ScreenOrientationMode } from './types';

export function isNativePlatform(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export function isNativeAndroid(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  } catch {
    return false;
  }
}

export async function configureAndroidImmersiveUi(): Promise<void> {
  if (!isNativeAndroid()) return;
  try {
    await StatusBar.setOverlaysWebView({ overlay: true });
  } catch {
    // Ignored on Android 15+ edge-to-edge where overlay is automatic
  }
  try {
    await StatusBar.setStyle({ style: Style.Dark });
  } catch {
    // Ignore on unsupported OS versions
  }
  try {
    await StatusBar.setBackgroundColor({ color: '#0b0e14' });
  } catch {
    // Ignore on Android 15+
  }
  try {
    await StatusBar.hide();
  } catch {
    // Ignore if status bar API unavailable
  }
}

export async function setNativeScreenOrientation(
  mode: ScreenOrientationMode
): Promise<'locked' | 'unlocked' | 'unsupported'> {
  if (!isNativePlatform()) {
    return 'unsupported';
  }
  try {
    if (mode === 'auto') {
      await ScreenOrientation.unlock();
      return 'unlocked';
    }
    await ScreenOrientation.lock({
      orientation: mode === 'portrait' ? 'portrait' : 'landscape',
    });
    return 'locked';
  } catch {
    return 'unsupported';
  }
}

export interface NativeLifecycleHandlers {
  onBackground: () => void;
  onForeground: () => void;
  onBackButton: () => void;
}

export function subscribeNativeLifecycle(handlers: NativeLifecycleHandlers): () => void {
  if (!isNativePlatform()) {
    return () => {};
  }

  let disposed = false;
  const handles: Array<{ remove: () => Promise<void> }> = [];

  const register = async () => {
    try {
      const stateHandle = await CapacitorApp.addListener('appStateChange', ({ isActive }) => {
        if (isActive) {
          void configureAndroidImmersiveUi();
          handlers.onForeground();
        } else {
          handlers.onBackground();
        }
      });
      if (disposed) {
        void stateHandle.remove();
      } else {
        handles.push(stateHandle);
      }

      const pauseHandle = await CapacitorApp.addListener('pause', () => {
        handlers.onBackground();
      });
      if (disposed) {
        void pauseHandle.remove();
      } else {
        handles.push(pauseHandle);
      }

      const resumeHandle = await CapacitorApp.addListener('resume', () => {
        void configureAndroidImmersiveUi();
        handlers.onForeground();
      });
      if (disposed) {
        void resumeHandle.remove();
      } else {
        handles.push(resumeHandle);
      }

      const backHandle = await CapacitorApp.addListener('backButton', () => {
        handlers.onBackButton();
      });
      if (disposed) {
        void backHandle.remove();
      } else {
        handles.push(backHandle);
      }
    } catch {
      // Ignore if native plugin bridge unavailable in non-native environment
    }
  };

  void register();

  return () => {
    disposed = true;
    for (const h of handles) {
      void h.remove();
    }
  };
}

export async function exitNativeApp(): Promise<void> {
  if (!isNativeAndroid()) return;
  try {
    await CapacitorApp.exitApp();
  } catch {
    // Ignore
  }
}
