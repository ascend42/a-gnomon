/**
 * #gui-session-window: gui.open (the main window's landing on a session and card) is checked by the contract's own
 * validateGuiOpen; a refused notification lands nothing.
 */
import { describe, expect, it } from 'vitest';
import { parseGuiOpen } from '../src/core/session-show.js';

const HSID = 'hsid:v1:01ARZ3NDEKTSV4RRFFQ69G5FAV';
const CARD = 'card:01ARZ3NDEKTSV4RRFFQ69G5FAV';

describe('gui.open parses to the session and the card, or nothing', () => {
  it('a valid open names the session, and the card when there is one', () => {
    expect(parseGuiOpen({ hsid: HSID, cardId: CARD })).toEqual({ hsid: HSID, cardId: CARD });
    expect(parseGuiOpen({ hsid: HSID })).toEqual({ hsid: HSID, cardId: null });
  });
  it('refuses an extra key (an approval is not in it), a bad hsid, and a bad card id', () => {
    expect(parseGuiOpen({ hsid: HSID, cardId: CARD, allow: true })).toBeNull();
    expect(parseGuiOpen({ hsid: 'hsid:v2:01ARZ3NDEKTSV4RRFFQ69G5FAV' })).toBeNull();
    expect(parseGuiOpen({ hsid: HSID, cardId: 'card:not-a-ulid' })).toBeNull();
    expect(parseGuiOpen(null)).toBeNull();
  });
});
