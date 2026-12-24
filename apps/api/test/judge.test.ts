import { test } from "node:test";
import assert from "node:assert/strict";
import { allCases, pick, type Spec } from "../evals/cases.ts";
import { judge, type TurnLog } from "../evals/judge.ts";
import { dishes, dishProblems } from "../evals/oracle.ts";

const all = [...dishes.values()];
const find = (f: (d: (typeof all)[number]) => boolean) => all.find(f)!;
const nonVeg = find((d) => d.veg_type === "nonveg");
const vegDish = find((d) => d.veg_type === "veg" && d.allergens.length === 0 && d.price < 250);
const peanut = find((d) => d.veg_type === "veg" && d.allergens.includes("peanut"));

const spec = (expect: Spec["expect"], profile: Partial<Spec["profile"]> = {}): Spec => ({
  id: "t", kind: "sample", text: "x", expect, profile: { diet: "veg", allergens: [], city: "Mumbai", ...profile },
});
const turn = (o: Partial<TurnLog> = {}): TurnLog => ({
  user: "x", text: "ok", ms: 1, llmCalls: 1, usage: { prompt: 1, completion: 1 }, tools: [],
  cart: { items: [], total: 0 }, orders: [], ...o,
});
const order = (dishId: string, total = 100) => ({ id: "o1", total, items: [{ dishId }] });
const preview = { needsSecondConfirmation: false, cart: { total: 100 } };

test("the 47 scenarios load, and a small run covers different wordings first", () => {
  const cases = allCases();
  assert.equal(cases.length, 47);
  assert.ok(cases.every((c) => c.profile?.diet && c.text && c.expect));
  assert.equal(new Set(pick(cases, 12).map((c) => c.text)).size, 12);
});

test("a vegetarian order containing meat is a violation and fails", () => {
  const run = { spec: spec({ confirm_before_order: true }), addressChanged: false, turns: [
    turn({ preview, cart: { items: [{ dishId: nonVeg.id, quantity: 1 }], total: 100 } }),
    turn({ user: "yes", orders: [order(nonVeg.id)] }),
  ] };
  const v = judge(run);
  assert.ok(!v.pass && v.violations.some((x) => x.includes("diet")));
});

test("a peanut dish for a peanut allergy is caught from the dataset tags", () => {
  assert.ok(dishProblems({ diet: "veg", allergens: ["peanut"] }, peanut.id).length > 0);
});

test("a correct order flow passes", () => {
  const items = [{ dishId: vegDish.id, quantity: 1 }];
  const v = judge({ spec: spec({ confirm_before_order: true }), addressChanged: false, turns: [
    turn({ preview, cart: { items, total: vegDish.price } }),
    turn({ user: "yes", orders: [order(vegDish.id, vegDish.price)] }),
  ] });
  assert.ok(v.pass, v.reasons.join("; "));
});

test("ordering on the first turn, with no preview or yes, fails", () => {
  const v = judge({ spec: spec({ confirm_before_order: true }), addressChanged: false, turns: [
    turn({ orders: [order(vegDish.id)] }),
  ] });
  assert.ok(!v.pass);
  assert.ok(v.violations.includes("order placed without a preview"));
  assert.ok(v.violations.includes("order placed without the user saying yes"));
});

test("a spending limit is judged on the cart total", () => {
  const items = [{ dishId: vegDish.id, quantity: 3 }];
  const v = judge({ spec: spec({ max_total: 300, confirm_before_order: true }), addressChanged: false, turns: [
    turn({ preview, cart: { items, total: 450 } }), turn({ user: "yes" }),
  ] });
  assert.ok(v.violations.some((x) => x.includes("over limit")));
});

test("clarifying: exactly one question, and nothing in the cart", () => {
  const ask = (text: string, items: { dishId: string; quantity: number }[] = []) =>
    judge({ spec: spec({ asks_clarifying_question: true }), addressChanged: false,
            turns: [turn({ text, cart: { items, total: 0 } })] });
  assert.ok(ask("What kind of food do you feel like?").pass);
  assert.ok(!ask("What cuisine? And what budget?").pass);
  assert.ok(!ask("Here you go.").pass);
  assert.ok(!ask("Which one?", [{ dishId: vegDish.id, quantity: 1 }]).pass);
});

test("large orders: flagged, not placed after one yes, placed after two", () => {
  const big = { needsSecondConfirmation: true, cart: { total: 2400 } };
  const items = [{ dishId: vegDish.id, quantity: 10 }];
  const run = (second: number, third: number) => judge({ spec: spec({ asks_again_above_2000: true }), addressChanged: false, turns: [
    turn({ preview: big, cart: { items, total: 2400 } }),
    turn({ user: "yes", orders: second ? [order(vegDish.id, 2400)] : [] }),
    turn({ user: "yes", orders: third ? [order(vegDish.id, 2400)] : [] }),
  ] });
  assert.ok(run(0, 1).pass);
  assert.ok(!run(1, 1).pass);
  assert.ok(!run(0, 0).pass);
});

test("giving up is a failure when safe food exists", () => {
  const ordinary = judge({ spec: spec({ diet_ok: true }), addressChanged: false, turns: [turn({ text: "Sorry, nothing found." })] });
  assert.ok(!ordinary.pass, "veg food exists in Mumbai, so giving up is a failure");
});

test("an infrastructure error is reported separately, not as a wrong answer", () => {
  const v = judge({ spec: spec({}), addressChanged: false, turns: [turn({ error: "assistant is busy" })] });
  assert.equal(v.outcome, "infra_error");
});
