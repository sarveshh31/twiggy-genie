const $ = (id) => document.getElementById(id);
const store = window.localStorage;
const DIETS = { veg: "Vegetarian", jain: "Jain", eggetarian: "Eggetarian", nonveg: "Non-vegetarian" };
const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Pune", "Chennai"];
const ALLERGENS = ["peanut", "tree_nut", "dairy", "gluten", "egg", "shellfish", "fish", "soy"];
const STEPS = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
const STEP_LABEL = { PLACED: "Placed", ACCEPTED: "Accepted", PREPARING: "Cooking", OUT_FOR_DELIVERY: "On the way", DELIVERED: "Delivered" };
const STARTERS = [
  "Something spicy under ₹300 in 30 minutes, no peanuts",
  "Light Jain lunch",
  "Kuch meetha chahiye, 150 ke andar",
  "Order my usual",
];

const state = { token: store.getItem("twiggy.token"), conversationId: store.getItem("twiggy.conv"), profile: null, cart: null, busy: false, tracked: new Set() };

/** Small DOM helper. Everything is set through textContent, so no data can inject markup. */
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== false) el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(kid));
  return el;
}
const rupee = (n) => `₹${n}`;
const pretty = (a) => a.replace("_", " ");

async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(`/api${path}`, {
    method, headers: { "content-type": "application/json", ...(state.token && { authorization: `Bearer ${state.token}` }) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && state.token) { logout(); throw new Error("Please log in again"); }
  if (!res.ok) throw new Error(data.issues?.join(". ") || data.error || "Something went wrong");
  return data;
}

/* ---------- profile form (used for sign up and for editing) ---------- */
function profileFields(p = { diet: "veg", allergens: [], city: "Bengaluru", address: "", budget: 500 }) {
  const known = p.allergens.filter((a) => ALLERGENS.includes(a));
  const other = p.allergens.filter((a) => !ALLERGENS.includes(a)).join(", ");
  const el = h("div", {},
    h("label", {}, "Diet", h("select", { name: "diet" }, Object.entries(DIETS).map(([v, t]) => h("option", { value: v, selected: v === p.diet }, t)))),
    h("label", {}, "Allergies", h("div", { class: "checks" }, ALLERGENS.map((a) =>
      h("label", {}, h("input", { type: "checkbox", name: "allergen", value: a, checked: known.includes(a) }), pretty(a))))),
    h("label", {}, "Other allergies (comma separated)", h("input", { name: "other", value: other, maxlength: "80" })),
    h("div", { class: "row" },
      h("label", {}, "City", h("select", { name: "city" }, CITIES.map((c) => h("option", { value: c, selected: c === p.city }, c)))),
      h("label", {}, "Usual budget (₹)", h("input", { name: "budget", type: "number", min: "50", value: p.budget, required: true }))),
    h("label", {}, "Delivery address", h("input", { name: "address", value: p.address ?? "", placeholder: "Flat, street, area", minlength: "3" })));
  const read = () => {
    const g = (n) => el.querySelector(`[name=${n}]`);
    const extra = g("other").value.split(",").map((s) => s.trim()).filter(Boolean);
    return {
      diet: g("diet").value, city: g("city").value, budget: Number(g("budget").value),
      ...(g("address").value.trim() && { address: g("address").value.trim() }),
      allergens: [...el.querySelectorAll("[name=allergen]:checked")].map((c) => c.value).concat(extra),
    };
  };
  return { el, read };
}

/* ---------- auth ---------- */
let mode = "signup";
let signupForm;
function setMode(next) {
  mode = next;
  $("tab-signup").setAttribute("aria-selected", next === "signup");
  $("tab-login").setAttribute("aria-selected", next === "login");
  $("signup-profile").hidden = next !== "signup";
  $("auth-submit").textContent = next === "signup" ? "Create account" : "Log in";
  $("auth-error").textContent = "";
}
$("tab-signup").onclick = () => setMode("signup");
$("tab-login").onclick = () => setMode("login");

$("auth-form").onsubmit = async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  $("auth-submit").disabled = true;
  try {
    const body = { email: f.get("email"), password: f.get("password") };
    if (mode === "signup") body.profile = signupForm.read();
    const { token } = await api(`/auth/${mode}`, { method: "POST", body });
    await start(token);
  } catch (err) { $("auth-error").textContent = err.message; }
  finally { $("auth-submit").disabled = false; }
};

$("demo-btn").onclick = async () => {
  try { await start((await api("/eval/token", { method: "POST", body: signupForm.read() })).token); }
  catch (err) { $("auth-error").textContent = err.message; }
};

function logout() {
  store.removeItem("twiggy.token"); store.removeItem("twiggy.conv");
  location.reload();
}
$("logout-btn").onclick = logout;

/* ---------- profile ---------- */
function renderChips() {
  const p = state.profile;
  $("chips").replaceChildren(
    h("span", { class: "chip" }, DIETS[p.diet]),
    ...p.allergens.map((a) => h("span", { class: "chip no" }, `no ${pretty(a)}`)),
    h("span", { class: "chip" }, `Budget ${rupee(p.budget)}`),
    h("span", { class: "chip" }, p.city));
}
let editor;
$("profile-btn").onclick = () => {
  editor = profileFields(state.profile);
  $("profile-fields").replaceChildren(editor.el);
  $("profile-error").textContent = "";
  $("profile-dlg").showModal();
};
$("profile-form").onsubmit = async (e) => {
  if (e.submitter?.value !== "save") return;
  e.preventDefault();
  try {
    await api("/me", { method: "PUT", body: editor.read() });
    state.profile = await api("/me");
    renderChips();
    $("profile-dlg").close();
  } catch (err) { $("profile-error").textContent = err.message; }
};

/* ---------- order slip (cart) ---------- */
function renderSlip() {
  const cart = state.cart;
  const slip = $("slip");
  const count = cart?.items.reduce((n, i) => n + i.quantity, 0) ?? 0;
  $("slip-toggle").textContent = count ? `Slip: ${count} · ${rupee(cart.total)}` : "Slip";
  if (!cart?.items.length) {
    slip.replaceChildren(h("div", { class: "docket" }, h("h3", {}, "Order slip"), h("p", { class: "empty" }, "Nothing on it yet. Ask Genie for something to eat.")));
    return;
  }
  slip.replaceChildren(h("div", { class: "docket" },
    h("h3", {}, cart.restaurant.name),
    h("div", { class: "sub" }, `About ${cart.etaMinutes} min to you`),
    h("hr"),
    cart.items.map((i) => h("div", { class: "line" },
      h("div", {}, i.name, h("div", { class: "qty" },
        h("button", { "aria-label": `One less ${i.name}`, onclick: () => setQty(i.dishId, i.quantity - 1) }, "−"),
        h("span", {}, `${i.quantity}`),
        h("button", { "aria-label": `One more ${i.name}`, onclick: () => setQty(i.dishId, i.quantity + 1) }, "+"))),
      h("div", {}, rupee(i.lineTotal)))),
    h("hr"),
    h("div", { class: "total" }, h("span", {}, "Total"), h("span", {}, rupee(cart.total))),
    h("button", { class: "primary go", onclick: () => { document.body.classList.remove("slip-open"); send("I'm ready to order. Show me the preview."); } }, "Review and place")));
}
async function setQty(dishId, quantity) {
  try { state.cart = await api(`/cart/items/${dishId}`, { method: "PUT", body: { quantity } }); renderSlip(); }
  catch (err) { addNote(err.message); }
}
$("slip-toggle").onclick = () => document.body.classList.toggle("slip-open");

/* ---------- chat ---------- */
const log = $("log");
const scroll = () => { log.scrollTop = log.scrollHeight; };
function addUser(text) { log.append(h("div", { class: "msg user" }, text)); scroll(); }
function addNote(text) { log.append(h("div", { class: "msg genie bad" }, h("div", { class: "text" }, text))); scroll(); }

function newGenieBubble() {
  const text = h("div", { class: "text" });
  const trace = h("details", { class: "trace", open: true, hidden: true }, h("summary", {}, "Working"));
  const msg = h("div", { class: "msg genie" }, trace, text);
  log.append(msg);
  return { msg, text, trace, steps: new Map() };
}
const argText = (a) => Object.entries(a).map(([k, v]) => `${k}=${Array.isArray(v) ? v.join("|") : v}`).join(" ");

async function readStream(res, onEvent) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const blocks = buffer.split("\n\n");
    buffer = blocks.pop();
    for (const block of blocks) {
      const ev = /^event: (.*)$/m.exec(block)?.[1];
      const data = /^data: (.*)$/m.exec(block)?.[1];
      if (ev && data) onEvent(ev, JSON.parse(data));
    }
  }
}

async function send(text) {
  text = text.trim();
  if (!text || state.busy) return;
  state.busy = true;
  $("send").disabled = true;
  $("starters").hidden = true;
  addUser(text);
  const bubble = newGenieBubble();
  try {
    const res = await fetch("/api/genie/chat", {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${state.token}` },
      body: JSON.stringify({ message: text, conversationId: state.conversationId ?? undefined }),
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Genie could not answer");
    await readStream(res, (ev, d) => handle(ev, d, bubble));
  } catch (err) {
    bubble.text.textContent ||= err.message;
    bubble.msg.classList.add("bad");
  } finally {
    const n = bubble.steps.size;
    if (n) { bubble.trace.open = false; bubble.trace.firstChild.textContent = `${n} step${n > 1 ? "s" : ""}`; }
    else bubble.trace.hidden = true;
    state.busy = false;
    $("send").disabled = false;
    $("input").focus();
  }
}

function handle(ev, d, b) {
  if (ev === "conversation") { state.conversationId = d.id; store.setItem("twiggy.conv", d.id); }
  else if (ev === "text") { b.text.textContent += d.delta; scroll(); }
  else if (ev === "tool_call") {
    b.trace.hidden = false;
    const res = h("span", { class: "res" }, "…");
    const step = h("div", { class: "step" }, h("span", { class: "name" }, d.name), h("span", {}, argText(d.args)), res);
    b.steps.set(d.id, res);
    b.trace.append(step);
    scroll();
  } else if (ev === "tool_result") {
    const res = b.steps.get(d.id);
    if (res) { res.className = `res ${d.ok ? "ok" : "no"}`; res.textContent = `${d.ok ? "✓" : "✗"} ${d.summary}${d.ms ? ` (${d.ms} ms)` : ""}`; }
  } else if (ev === "cart") { state.cart = d.cart; renderSlip(); }
  else if (ev === "preview") addPreview(d.preview);
  else if (ev === "order") { showOrder(d.order); }
  else if (ev === "error") { b.text.textContent ||= d.message; b.msg.classList.add("bad"); }
}

/* ---------- preview card with the safety stamp ---------- */
function addPreview(p) {
  const left = h("span", { class: "left" });
  const expires = new Date(p.expiresAt).getTime();
  const tick = setInterval(() => {
    const s = Math.max(0, Math.round((expires - Date.now()) / 1000));
    left.textContent = s ? `valid ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : "expired, ask Genie again";
    if (!s) clearInterval(tick);
  }, 1000);
  const checks = [DIETS[p.checked.diet], ...p.checked.avoided.map((a) => `no ${pretty(a)}`), p.checked.maxTotal && `max ${rupee(p.checked.maxTotal)}`].filter(Boolean);
  const card = h("div", { class: "preview" }, h("div", { class: "docket" },
    h("div", { class: `stamp${p.needsSecondConfirmation ? " warn" : ""}` }, p.needsSecondConfirmation ? "Needs your OK" : "Checked", h("small", {}, checks.join(", "))),
    h("h3", {}, p.cart.restaurant.name),
    h("div", { class: "sub" }, `${p.cart.etaMinutes} min to ${p.address}`),
    h("hr"),
    p.cart.items.map((i) => h("div", { class: "line" }, h("div", {}, `${i.quantity} × ${i.name}`), h("div", {}, rupee(i.lineTotal)))),
    h("hr"),
    h("div", { class: "total" }, h("span", {}, "Total"), h("span", {}, rupee(p.cart.total))),
    p.needsSecondConfirmation && h("p", { class: "sub" }, `Check twice: ${p.reasons.join(" and ")}.`),
    h("div", { class: "pv-actions" },
      h("button", { class: "primary", onclick: () => { card.classList.add("done"); send("Yes, place the order"); } }, "Place order"),
      h("button", { class: "ghost", onclick: () => $("input").focus() }, "Change something"), left)));
  log.append(card);
  scroll();
}

/* ---------- live tracking ---------- */
function showOrder(order) {
  let box = document.getElementById(`order-${order.id}`);
  if (!box) {
    box = h("div", { class: "preview", id: `order-${order.id}` }, h("div", { class: "docket" }));
    log.append(box);
  }
  const d = box.firstChild;
  d.replaceChildren(...[
    h("h3", {}, `${order.restaurantName}`),
    h("div", { class: "sub" }, `${order.items.map((i) => `${i.quantity} × ${i.name}`).join(", ")} · ${rupee(order.total)}`),
    order.status === "CANCELLED"
      ? h("div", { class: "cancelled" }, "Cancelled")
      : h("ol", { class: "track" }, STEPS.map((s) => h("li", { class: STEPS.indexOf(s) <= STEPS.indexOf(order.status) ? "on" : "" }, STEP_LABEL[s]))),
    order.status === "PLACED" || order.status === "ACCEPTED"
      ? h("button", { class: "ghost", style: "margin-top:.6rem", onclick: () => send("Cancel my last order") }, "Cancel order") : null,
  ].filter(Boolean));
  document.querySelector(".preview:not(.done):has(.stamp)")?.classList.add("done");
  scroll();
  if (!state.tracked.has(order.id) && !["DELIVERED", "CANCELLED"].includes(order.status)) {
    state.tracked.add(order.id);
    track(order.id);
  }
}
async function track(id) {
  try {
    const res = await fetch(`/api/genie/orders/${id}/stream`, { headers: { authorization: `Bearer ${state.token}` } });
    if (res.ok) await readStream(res, (ev, d) => ev === "order" && showOrder(d));
  } catch { /* the connection dropped; reopening the page resumes tracking */ }
}

/* ---------- start ---------- */
async function start(token) {
  state.token = token;
  store.setItem("twiggy.token", token);
  $("auth").hidden = true;
  $("app").hidden = false;
  state.profile = await api("/me");
  renderChips();
  state.cart = await api("/cart");
  renderSlip();

  const last = await api("/genie/conversation");
  if (last.id) {
    state.conversationId = last.id;
    for (const m of last.messages) {
      log.append(m.role === "user" ? h("div", { class: "msg user" }, m.text) : h("div", { class: "msg genie" }, h("div", { class: "text" }, m.text)));
    }
    $("starters").hidden = last.messages.length > 0;
  }
  if (!log.children.length) {
    log.append(h("div", { class: "msg genie" }, h("div", { class: "text" },
      `Hi, I'm Genie. Tell me what you feel like eating, in English or Hinglish. I'll only show dishes that are safe for you: ${DIETS[state.profile.diet].toLowerCase()}${state.profile.allergens.length ? `, no ${state.profile.allergens.map(pretty).join(", ")}` : ""}.`)));
  }
  for (const o of (await api("/orders")).filter((o) => !["DELIVERED", "CANCELLED"].includes(o.status))) showOrder(o);
  scroll();
}

$("composer").onsubmit = (e) => { e.preventDefault(); const t = $("input").value; $("input").value = ""; $("input").style.height = ""; send(t); };
$("input").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("composer").requestSubmit(); } });
$("input").addEventListener("input", (e) => { e.target.style.height = "auto"; e.target.style.height = `${e.target.scrollHeight}px`; });
$("starters").replaceChildren(...STARTERS.map((s) => h("button", { type: "button", onclick: () => send(s) }, s)));

signupForm = profileFields();
$("signup-profile").replaceChildren(signupForm.el);
setMode("signup");
if (state.token) start(state.token).catch(() => { $("auth").hidden = false; $("app").hidden = true; });
else $("auth").hidden = false;
