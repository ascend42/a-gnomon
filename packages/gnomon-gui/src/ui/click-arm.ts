/**
 * @symbol #gui-click-approvals
 *
 * The once-per-launch arming toast (Mika review on #159). A PERSISTENT warn toast shown through toasts().show, so no
 * notice replaces it; only the person's own close (or a done unlock) dismisses it. Its key is the person's trusted
 * press; while the password dialog is up the key is busy (aria-disabled, aria-busy, "Waiting for your password…") and
 * a second press does nothing; a failed or declined password restores the key.
 */
import { ARM_KEY_ARIA, ARM_KEY_BUSY, ARM_KEY_LABEL, ARM_TOAST_TEXT } from '../core/click-approvals.js';
import type { ToastHandle, Toasts } from './toasts.js';

function setBusy(key: HTMLButtonElement | null, busy: boolean): void {
  if (!key) return;
  if (busy) {
    key.setAttribute('aria-disabled', 'true');
    key.setAttribute('aria-busy', 'true');
    key.textContent = ARM_KEY_BUSY;
  } else {
    key.removeAttribute?.('aria-disabled');
    key.removeAttribute?.('aria-busy');
    key.textContent = ARM_KEY_LABEL;
  }
}

/** Show the arming toast; `arm` sends request.presence.mode{op:'arm'} and resolves true when clicks are unlocked. */
export function showArmToast(t: Toasts, arm: () => Promise<boolean>, onClose?: () => void): ToastHandle {
  let busy = false;
  const h: ToastHandle = t.show(ARM_TOAST_TEXT, {
    kind: 'warn',
    persistent: true,
    ...(onClose ? { onClose } : {}),
    key: {
      label: ARM_KEY_LABEL,
      ariaLabel: ARM_KEY_ARIA,
      onPress: (e) => {
        if (!e.isTrusted || busy) return; // G-GUI-04, and one password at a time
        busy = true;
        setBusy(h.keyEl, true);
        void arm()
          .catch(() => false)
          .then((ok) => {
            busy = false;
            if (ok) h.dismiss();
            else setBusy(h.keyEl, false);
          });
      },
    },
  });
  return h;
}
