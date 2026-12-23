import { test } from "node:test";
import assert from "node:assert/strict";
import { gatePlaceOrder, isAffirmative, newState } from "../src/genie/guard.ts";

test("only a clear, short yes counts", () => {
  for (const yes of ["yes", "Yes!", "yes please", "ok", "go ahead", "haan", "Haan kar do", "place the order", "done"]) {
    assert.ok(isAffirmative(yes), yes);
  }
  for (const no of ["no", "yes but make it two", "wait", "nahi", "swap the paneer", "what is the total?",
                    "ok but without onions", "sure, add a lassi too", "", "tell me more about it please yes"]) {
    assert.ok(!isAffirmative(no), no);
  }
});

const pending = (extra = {}) => ({
  confirmationId: "real-id", total: 500, needsSecond: false, reasons: [], shownTurn: 1, secondAsked: false, ...extra,
});

test("place_order needs a preview, shown earlier, and the user's own yes", () => {
  const state = newState();
  state.turn = 1;
  assert.equal(gatePlaceOrder(state, "yes").allow, false); // nothing previewed

  state.pending = pending();
  assert.equal(gatePlaceOrder(state, "yes").allow, false); // same turn as the preview

  state.turn = 2;
  assert.equal(gatePlaceOrder(state, "make it two").allow, false);
  const gate = gatePlaceOrder(state, "yes");
  assert.ok(gate.allow && gate.args.confirmation_id === "real-id" && !("confirm_total" in gate.args));
});

test("large orders need a second, separate yes, and code supplies the total", () => {
  const state = newState();
  state.turn = 2;
  state.pending = pending({ total: 2400, needsSecond: true, reasons: ["the total is above ₹2000"] });
  const first = gatePlaceOrder(state, "yes");
  assert.ok(!first.allow && first.message.includes("₹2400"));
  assert.equal(gatePlaceOrder(state, "yes").allow, false); // same turn: still waiting
  state.turn = 3;
  const second = gatePlaceOrder(state, "yes");
  assert.ok(second.allow && second.args.confirm_total === 2400);
});
