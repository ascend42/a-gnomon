/**
 * @symbol #app-window
 *
 * #app-window (design 2.8; Aegis re-check R1): what a GUI page's window may do, read from the connection it came in on.
 * Two facts, both kernel-set (never a client value):
 *
 *   - ownWindow: Gnomon's own app window. It is app-bound (the wrapper's launch token, minted on the wrapper channel) and
 *     it was not opened by an app. Only such a window may widen a setting or open pairing.
 *   - openedByApp: an app opened this page (a show's small window). The mark is set at the launch (web/endpoint.ts) and
 *     carried through a resume (web/resume.ts). A connection with no mark is treated as opened by an app.
 *
 * The permission path (broker/) never imports this file: the broker reads the two plain booleans the dispatcher copies
 * from these facts onto the decide context. Nothing here logs and nothing here reads a setting.
 */

/** The fields of a connection these facts read. Anything unknown answers the safe side (openedByApp true). */
export interface AppWindowConnection {
  /** the connection's credential: only `gui` is a page */
  readonly credential?: string | undefined;
  /**
   * the page's hello surface (browser | wrapper), REQUIRED: it is what makes a page Gnomon's landing or own window. The
   * connection keeps it at client.surface, so every caller passes `surface: c.client?.surface ?? null` explicitly; an absent
   * field here would read undefined and silently make no page the main window (Aegis finding, app-daemon-show).
   */
  readonly surface: string | null;
  /** the launch token was minted on the wrapper channel and loaded by the wrapper (web/endpoint.ts) */
  readonly appBound?: boolean | undefined;
  /** the launch or resume binding's mark: false only for a page the person opened (absent counts as opened by an app; a resume record always names one) */
  readonly openedByApp?: boolean | undefined;
}

export interface AppWindowFacts {
  readonly ownWindow: boolean;
  readonly openedByApp: boolean;
  /** the mark is known: a gui page whose launch or resume says it was not opened by an app (absent is unknown) */
  readonly known: boolean;
  /**
   * LANDING: a wrapper page no app opened. It approves nothing, so it needs no app-bound token: it is where gui.open and a
   * main-window show land. Widening is a different question and still needs ownWindow (app-bound).
   */
  readonly landing: boolean;
}

/** The facts of one connection. A non-page (device, CLI, read token) is never an app-opened window. */
export function appWindowFacts(c: AppWindowConnection): AppWindowFacts {
  const openedByApp = c.credential === 'gui' ? c.openedByApp !== false : false;
  const ownWindow = c.credential === 'gui' && c.appBound === true && c.surface === 'wrapper' && !openedByApp;
  const known = c.credential === 'gui' && c.openedByApp === false;
  const landing = known && c.surface === 'wrapper';
  return { ownWindow, openedByApp, known, landing };
}

/** What the home is: a development home (the `developmentHome` start option, set by `gnomon dev`) lets a plain known page widen; no other home does. */
export interface AppWindowHome {
  readonly developmentHome: boolean;
}

/**
 * Whether a window may widen a setting or open pairing (R1, and the re-check's development rule). A page whose mark is
 * unknown, or that an app opened, never may, in any home. Otherwise: Gnomon's own app window may; a plain gui page the
 * person opened may only in a development home. Every route that widens uses this, with the home it runs in.
 */
export function appWindowMayWiden(f: AppWindowFacts, home: AppWindowHome = { developmentHome: false }): boolean {
  if (!f.known || f.openedByApp) return false;
  return f.ownWindow || home.developmentHome;
}
