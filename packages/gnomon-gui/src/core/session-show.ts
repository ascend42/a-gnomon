/**
 * @symbol #gui
 *
 * #gui the `gui.show` notification (design 4b; the contract shape the kernel adds to #app-link). A show names a session
 * and a window; the page answers it with request.app.window (shown, in-use or open-main). No cards travel in it. PURE:
 * the parse is checked here and nothing else is read from the notification.
 */
import { validateGuiOpen, validateGuiShow } from '@a-company/gnomon-contracts';

/** The app the show is for: its id and its verified identifier (never the app's own claim). */
export interface ShowApp {
  appId: string;
  identifier: string;
}

export interface GuiShow {
  showId: string;
  hsid: string;
  window: 'small' | 'main';
  /** the instant the kernel accepted the show (ms since the epoch) */
  openedAt: number;
  keyboard: boolean;
  /** the show wait in ms (showWaitOf of the kernel's value) */
  showWait: number;
  appWindowApprove: boolean;
  app: ShowApp;
}

/**
 * The parse of a gui.show notification's params, checked by the contract's own validateGuiShow (every field required,
 * closed keys, showWait 200 to 3000 ms). null when the validator refuses it: the page then answers nothing.
 */
export function parseGuiShow(v: unknown): GuiShow | null {
  if (validateGuiShow(v).length > 0) return null;
  const o = v as {
    showId: string;
    hsid: string;
    window: 'small' | 'main';
    openedAt: string;
    keyboard: boolean;
    showWait: number;
    appWindowApprove: boolean;
    app: { appId: string; identifier: string };
  };
  return {
    showId: o.showId,
    hsid: o.hsid,
    window: o.window,
    openedAt: Date.parse(o.openedAt),
    keyboard: o.keyboard,
    showWait: o.showWait,
    appWindowApprove: o.appWindowApprove,
    app: { appId: o.app.appId, identifier: o.app.identifier },
  };
}

/** The answer the page sends: shown (the window shows the session now), in-use (it did not move), or open-main. */
export function showAnswer(op: 'shown' | 'in-use', showId: string, hsid: string): { op: 'shown' | 'in-use'; showId: string; hsid: string } {
  return { op, showId, hsid };
}

/** gui.open (the main window only): the session to focus and the card to land on, or none; the person's own press. */
export interface GuiOpen {
  hsid: string;
  /** the card the press was on (its id), or null: land on the session only */
  cardId: string | null;
}

/** The parse of a gui.open notification's params, checked by validateGuiOpen; null when the validator refuses it. */
export function parseGuiOpen(v: unknown): GuiOpen | null {
  if (validateGuiOpen(v).length > 0) return null;
  const o = v as { hsid: string; cardId?: unknown };
  return { hsid: o.hsid, cardId: typeof o.cardId === 'string' ? o.cardId : null };
}
