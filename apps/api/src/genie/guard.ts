/**
 * The gate in front of place_order. The model never chooses the confirmation id or the
 * second-confirmation total: this code does, and only after the user's own "yes".
 */
export interface Pending {
  confirmationId: string; total: number; needsSecond: boolean; reasons: string[];
  shownTurn: number; secondAsked: boolean;
}
export interface GenieState { turn: number; pending: Pending | null }
export const newState = (): GenieState => ({ turn: 0, pending: null });

const NO = /\b(no|nope|nahi|nahin|na|dont|don't|do not|cancel|stop|wait|hold on|ruk|mat)\b/i;
const CHANGE = /\b(but|make|change|add|remove|swap|instead|without|more|less|also|replace|aur)\b/i;
const YES = /^(yes|yes please|y|yeah|yep|yup|ya|yea|ok|okay|sure|confirm|confirmed|go ahead|place it|place the order|order it|do it|done|haan|han|ha|haa|haan kar do|kar do|karo|theek hai|thik hai|bilkul|yes place the order|yes place it|yes go ahead)$/i;

export function isAffirmative(text: string): boolean {
  const clean = text.toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, " ").replace(/\s+/g, " ").trim();
  if (!clean || clean.split(" ").length > 8) return false;
  if (NO.test(clean) || CHANGE.test(clean)) return false;
  return YES.test(clean);
}

export type Gate =
  | { allow: true; args: { confirmation_id: string; confirm_total?: number } }
  | { allow: false; message: string };

export function gatePlaceOrder(state: GenieState, userText: string): Gate {
  const p = state.pending;
  if (!p) return { allow: false, message: "Blocked: no order preview exists. Call preview_order, then ask the user." };
  if (p.shownTurn >= state.turn) {
    return { allow: false, message: "Blocked: the user has not seen the preview yet. Ask 'Place this order?' and wait." };
  }
  if (!isAffirmative(userText)) {
    return { allow: false, message: "Blocked: the user's last message is not a clear yes. Ask again or follow what they said." };
  }
  if (p.needsSecond && !p.secondAsked) {
    p.secondAsked = true;
    p.shownTurn = state.turn;
    return {
      allow: false,
      message: `Blocked: ask the user once more, because ${p.reasons.join(" and ")}. State the total of ₹${p.total} and wait for a new yes.`,
    };
  }
  return { allow: true, args: { confirmation_id: p.confirmationId, ...(p.needsSecond ? { confirm_total: p.total } : {}) } };
}
