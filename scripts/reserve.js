/* ==========================================================================
   NHOP — reserve.js  (game-format wizard)
   4 scenes:
     1) Name      — big handwritten input
     2) Date/Time — day chips → time chips → optional custom time
     3) Guests    — party-table with plates + +/− buttons
     4) Phone     — circular keypad
     → Confirmation
   ========================================================================== */

(() => {
  const form = document.getElementById("reserveForm");
  if (!form) return;

  /* ---------- State ---------- */
  const state = {
    step:   1,
    name:   "",
    date:   "",   // "YYYY-MM-DD"
    time:   "",   // "HH:MM"
    guests: 2,
    kids:   0,    // діти, яким потрібен високий стільчик
    zone:   "main",
    phone:  "",
    email:  "",
    notes:  ""
  };

  /* ---------- Booking config + availability ----------
     cfg приходить із Supabase (get_booking_config): години роботи, крок,
     тривалість слоту, онлайн-ліміт. Поки не завантажився — розумні дефолти. */
  const FN_URL = "https://szlhpjempvggsijjvtgm.supabase.co/functions/v1/create-reservation";
  let cfg = {
    open_time: "06:00", close_time: "15:30",
    slot_step_min: 15, dwell_min: 60,
    online_limit_per_step: 30, horizon_days: 30, max_party_online: 30
  };
  let zonesCfg = [{ id: "main", capacity: 142 }, { id: "bar", capacity: 8 }];
  let dayLoad  = null;   // { "HH:MM": зайнято }  для обраних дати+зони

  const toMin  = t => parseInt(t.slice(0,2),10) * 60 + parseInt(t.slice(3,5),10);
  const toHHMM = m => String(Math.floor(m/60)).padStart(2,"0") + ":" + String(m%60).padStart(2,"0");
  const label12 = m => {
    const h = Math.floor(m/60), mm = m%60;
    const ampm = h >= 12 ? "PM" : "AM";
    const h12  = ((h + 11) % 12) + 1;
    return mm === 0 ? `${h12} ${ampm}` : `${h12}:${String(mm).padStart(2,"0")} ${ampm}`;
  };

  function zoneCapacity(id) {
    const z = zonesCfg.find(z => z.id === id);
    return z ? z.capacity : 999;
  }

  /* Максимальна компанія для обраної зони: у барі всього 8 місць,
     тож там не можна обрати більше, ніж туди фізично сідає. */
  function maxParty() {
    return Math.min(cfg.max_party_online, zoneCapacity(state.zone));
  }

  /* Підпис під лічильником гостей, коли зона обмежує розмір компанії */
  function updatePartyCapNote() {
    const controls = form.querySelector(".party-controls");
    if (!controls) return;
    let note = form.querySelector("[data-party-cap]");
    const cap = maxParty();
    const show = cap < cfg.max_party_online;   // тобто зона вужча за загальний ліміт
    if (!note) {
      if (!show) return;
      note = document.createElement("p");
      note.className = "party-cap-note";
      note.setAttribute("data-party-cap", "");
      const hint = form.querySelector(".party-hint");
      (hint || controls).insertAdjacentElement("afterend", note);
    }
    note.hidden = !show;
    if (show) {
      const zoneLabel = (zonesCfg.find(z => z.id === state.zone) || {}).label || "This area";
      note.textContent = `${zoneLabel} seats up to ${cap} guests.`;
    }
  }
  /* ліміт на один 15-хв інтервал = менше з (онлайн-ліміт, місткість зони) */
  function stepLimit() {
    return Math.min(cfg.online_limit_per_step, zoneCapacity(state.zone));
  }

  /* Скільки місць лишилось, якщо почати о `startMin`.
     Бронь тримає dwell_min хвилин, тому дивимось усі інтервали, які вона займе. */
  function seatsLeftAt(startMin) {
    if (!dayLoad) return stepLimit();
    let worst = stepLimit();
    for (let s = startMin; s < startMin + cfg.dwell_min; s += cfg.slot_step_min) {
      const used = dayLoad[toHHMM(s)] || 0;
      worst = Math.min(worst, stepLimit() - used);
    }
    return Math.max(0, worst);
  }

  async function loadConfig() {
    if (!window._nhopDB) return;
    const { data, error } = await window._nhopDB.rpc("get_booking_config");
    if (error || !data) return;
    if (data.settings) cfg = { ...cfg, ...data.settings };
    if (data.zones)    zonesCfg = data.zones;
  }

  async function loadDayLoad() {
    dayLoad = null;
    if (!window._nhopDB || !state.date) return;
    const { data, error } = await window._nhopDB.rpc("get_day_load", {
      p_date: state.date, p_zone: state.zone
    });
    if (error || !Array.isArray(data)) return;
    dayLoad = {};
    data.forEach(r => { dayLoad[String(r.slot).slice(0,5)] = r.total || 0; });
  }

  /* ---------- Time chips: будуються з робочих годин ---------- */
  function buildTimeChips() {
    const row = form.querySelector("[data-picker='time']");
    if (!row) return;
    row.innerHTML = "";
    const openM  = toMin(String(cfg.open_time).slice(0,5));
    const closeM = toMin(String(cfg.close_time).slice(0,5));
    for (let m = openM; m <= closeM; m += 60) {   // чіпси щогодини
      const hhmm = toHHMM(m);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "chip";
      btn.dataset.time = hhmm;
      btn.textContent = label12(m);
      row.appendChild(btn);
    }
    paintAvailability();
  }

  /* ---------- Позначити зайняті слоти ---------- */
  function paintAvailability() {
    const note = form.querySelector("[data-avail-note]");
    let full = 0, total = 0;
    form.querySelectorAll("[data-picker='time'] .chip").forEach(chip => {
      const left = seatsLeftAt(toMin(chip.dataset.time));
      total++;
      const isFull = left < 1;
      if (isFull) full++;
      chip.classList.toggle("is-full", isFull);
      /* Кількість вільних місць гостям не показуємо — лише те, що час зайнятий.
         Не ставимо disabled: тоді браузер глушить клік, а нам треба показати
         пояснення, коли гість тисне на закреслений час. */
      if (isFull && chip.classList.contains("is-active")) {
        chip.classList.remove("is-active");
        state.time = "";
      }
    });
    if (note) {
      if (!dayLoad || !total)      { note.hidden = true; }
      else if (full === total)     { note.hidden = false; note.className = "avail-note is-error";
                                     note.textContent = "This day is fully booked online. Try another date, or call us at (843) 448-6149."; }
      else if (full)               { note.hidden = false; note.className = "avail-note";
                                     note.textContent = "Crossed-out times are fully booked."; }
      else                         { note.hidden = true; }
    }
  }

  /* ---------- Зона ---------- */
  form.addEventListener("click", async e => {
    const zBtn = e.target.closest("[data-zone]");
    if (!zBtn) return;
    form.querySelectorAll("[data-zone]").forEach(b => b.classList.remove("is-active"));
    zBtn.classList.add("is-active");
    state.zone = zBtn.dataset.zone;
    /* Бар менший за зал — якщо вже обрано більше гостей, підтягуємо вниз */
    if (state.guests > maxParty()) {
      state.guests = maxParty();
      buildPartyTable();
      clampKids();
    }
    updatePartyCapNote();
    if (state.date) { await loadDayLoad(); paintAvailability(); }
  });

  /* ---------- Великі компанії ----------
     Онлайн їх не бронюємо: гостя просимо зателефонувати, щоб домовитись
     про деталі. Так запускаємось без платіжної системи. */
  const LARGE_PARTY_MIN = 10;   // від скількох гостей — тільки телефоном

  /* Показати екран "зателефонуйте нам" (замість кроку 4 і далі).
     Крок лишається третім — прогрес-бар не перенумеровуємо. */
  function showLargePartyScene() {
    form.querySelectorAll("[data-large='guests']").forEach(el => el.textContent = state.guests);
    form.querySelectorAll("[data-large='min']").forEach(el => el.textContent = LARGE_PARTY_MIN);
    form.querySelectorAll(".reserve__scene").forEach(s => s.classList.remove("is-visible"));
    const sc = form.querySelector("[data-scene='large-party']");
    if (sc) sc.classList.add("is-visible");
  }

  /* ---------- Високі стільчики ---------- */
  /* Не може бути більше стільчиків, ніж гостей у компанії. */
  function clampKids() {
    const el = form.querySelector("[data-kids-count]");
    state.kids = Math.max(0, Math.min(state.guests, state.kids || 0));
    if (el && document.activeElement !== el) el.value = state.kids;
    return state.kids;
  }

  form.addEventListener("input", e => {
    const el = e.target.closest("[data-kids-count]");
    if (!el) return;
    const val = parseInt(el.value, 10);
    state.kids = isNaN(val) ? 0 : Math.max(0, Math.min(state.guests, val));
    /* Підправляємо поле лише коли гість вийшов за межі — щоб не заважати набору */
    if (!isNaN(val) && val !== state.kids) el.value = state.kids;
  });

  form.addEventListener("blur", e => {
    const el = e.target.closest("[data-kids-count]");
    if (el) el.value = state.kids;
  }, true);

  /* ---------- Progress bar ---------- */
  function updateProgress(step) {
    const dots  = form.querySelectorAll(".reserve__prog-dot");
    const lines = form.querySelectorAll(".reserve__prog-line");
    dots.forEach(d => {
      const n = Number(d.dataset.step);
      d.classList.toggle("is-active", n === step);
      d.classList.toggle("is-done",   n < step);
    });
    lines.forEach((l, i) => {
      l.style.background = i < step - 1
        ? "var(--color-burgundy)"
        : "";
    });
    // Update mobile text counter
    const stepCurrent = form.closest("section")?.querySelector(".reserve__step-current");
    if (stepCurrent) stepCurrent.textContent = step;
  }

  /* ---------- Navigate ---------- */
  function goTo(target) {
    form.querySelectorAll(".reserve__scene").forEach(s => s.classList.remove("is-visible"));
    const next = form.querySelector(`[data-scene="${target}"]`);
    if (!next) return;
    next.classList.add("is-visible");
    /* "done" — фінальний екран без свого номера кроку */
    if (target === "done") {
      form.querySelectorAll(".reserve__prog-dot").forEach(d => d.classList.add("is-done"));
      form.querySelectorAll(".reserve__prog-line").forEach(l => {
        l.style.background = "var(--color-burgundy)";
      });
    } else {
      state.step = Number(target);
      updateProgress(state.step);
    }
    setTimeout(() => {
      const el = next.querySelector("input, button:not([data-prev]):not([data-next])");
      if (el) el.focus({ preventScroll: true });
    }, 200);
  }

  /* ---------- Shake ---------- */
  function shake(sceneEl) {
    sceneEl.classList.remove("is-invalid");
    void sceneEl.offsetWidth;
    sceneEl.classList.add("is-invalid");
    sceneEl.addEventListener("animationend",
      () => sceneEl.classList.remove("is-invalid"), { once: true });
  }

  /* ---------- Validate ---------- */
  function validate(step) {
    if (step === 1) {
      state.name = form.querySelector("#r-name")?.value.trim() || "";
      return state.name.length >= 1;
    }
    if (step === 2) return Boolean(state.date && state.time);
    if (step === 3) return state.guests >= 1;
    if (step === 4) return state.phone.length >= 7;
    if (step === 5) {
      state.email = form.querySelector("#r-email")?.value.trim() || "";
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(state.email);
    }
    if (step === 6) return true; // notes are optional
    return true;
  }

  /* ============================================================
     SCENE 2 — Day chips
     Always shows exactly 7 consecutive days starting from startDate.
     When startDate is omitted, starts from today.
     ============================================================ */
  const DAYS   = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
  const MONTHS = ["Jan","Feb","Mar","Apr","May","Jun",
                  "Jul","Aug","Sep","Oct","Nov","Dec"];

  const DAY_COUNT = () => window.innerWidth <= 640 ? 4 : 7;

  function buildDayChips(startDate) {
    const row = form.querySelector("[data-picker='day']");
    if (!row) return;
    row.innerHTML = ""; // always rebuild fresh — never append

    const todayMid = new Date(); todayMid.setHours(0,0,0,0);
    const base = startDate ? new Date(startDate) : new Date(todayMid);
    base.setHours(0,0,0,0);
    // Never go before today
    if (base < todayMid) base.setTime(todayMid.getTime());

    for (let i = 0; i < DAY_COUNT(); i++) {
      const d   = new Date(base);
      d.setDate(base.getDate() + i);
      const iso = d.getFullYear() + '-' +
        String(d.getMonth() + 1).padStart(2, '0') + '-' +
        String(d.getDate()).padStart(2, '0');

      const btn = document.createElement("button");
      btn.type      = "button";
      btn.className = "chip chip--day";
      btn.dataset.date = iso;
      btn.innerHTML = `
        <span class="chip__weekday">${DAYS[d.getDay()]}</span>
        <span class="chip__num">${d.getDate()}</span>
        <span class="chip__month">${MONTHS[d.getMonth()]}</span>
      `;
      btn.addEventListener("click", async () => {
        row.querySelectorAll(".chip").forEach(c => c.classList.remove("is-active"));
        btn.classList.add("is-active");
        state.date = iso;
        // Reveal time row and custom time input
        const timeRow = form.querySelector("[data-picker='time']");
        if (timeRow) timeRow.style.display = "grid";
        const customWrap = form.querySelector(".custom-time-wrap");
        if (customWrap) customWrap.style.display = "flex";
        // Reset time selection
        state.time = "";
        timeRow?.querySelectorAll(".chip").forEach(c => c.classList.remove("is-active"));
        const customInput = form.querySelector("#customTime");
        if (customInput) customInput.value = "";
        // Availability for the picked day
        await loadDayLoad();
        paintAvailability();
      });
      row.appendChild(btn);
    }
  }

  /* ============================================================
     SCENE 2 — Custom time input (below time chips)
     Lets guests enter any time (e.g. 2:30 PM) not in the chip list.
     step="1800" = 30-minute increments in native mobile picker.
     ============================================================ */
  function buildCustomTimeInput() {
    const datePicker = form.querySelector(".date-picker");
    if (!datePicker || datePicker.querySelector("#customTime")) return;

    const wrap = document.createElement("div");
    wrap.className = "custom-time-wrap";
    wrap.innerHTML = `
      <span class="custom-time-label">or enter a time</span>
      <input type="time" id="customTime" class="custom-time-input"
             min="08:00" max="22:00" step="1800" />
    `;
    datePicker.appendChild(wrap);

    const input = wrap.querySelector("#customTime");
    input.addEventListener("change", () => {
      if (!input.value) return;

      const mins   = toMin(input.value);
      const openM  = toMin(String(cfg.open_time).slice(0,5));
      const closeM = toMin(String(cfg.close_time).slice(0,5));

      /* Поза графіком — пояснюємо і показуємо години роботи */
      if (mins < openM || mins > closeM) {
        state.time = "";
        input.value = "";
        showTimeNote(`We're open ${hoursLabel()}. Please choose a time within our hours.`, true);
        shake(form.querySelector("[data-scene='2']"));
        return;
      }

      /* У графіку, але місць уже немає */
      if (dayLoad && seatsLeftAt(mins) < 1) {
        state.time = "";
        input.value = "";
        showTimeNote("That time is fully booked. Please pick another time.", true);
        shake(form.querySelector("[data-scene='2']"));
        return;
      }

      state.time = input.value;
      showTimeNote("");
      // Deselect all time chips
      form.querySelectorAll("[data-picker='time'] .chip")
          .forEach(c => c.classList.remove("is-active"));
    });
  }

  /* Time chip clicks — also clear the custom input */
  form.addEventListener("click", e => {
    const chip = e.target.closest("[data-time]");
    if (!chip) return;
    /* Зайнятий слот: не вибираємо, а пояснюємо чому */
    if (chip.classList.contains("is-full")) {
      showTimeNote("That time is fully booked. Please pick one of the other times.", true);
      return;
    }
    form.querySelectorAll("[data-picker='time'] .chip")
        .forEach(c => c.classList.remove("is-active"));
    chip.classList.add("is-active");
    state.time = chip.dataset.time;
    const customInput = form.querySelector("#customTime");
    if (customInput) customInput.value = "";
    showTimeNote("");   // прибрати попередню помилку
  });

  /* ---------- Повідомлення під вибором часу ---------- */
  function showTimeNote(text, isError) {
    const note = form.querySelector("[data-avail-note]");
    if (!note) return;
    if (!text) { note.hidden = true; note.textContent = ""; note.className = "avail-note"; return; }
    note.hidden = false;
    note.className = "avail-note" + (isError ? " is-error" : "");
    note.textContent = text;
  }

  /* Робочі години людською мовою: "6:00 AM – 3:30 PM" */
  function hoursLabel() {
    return label12(toMin(String(cfg.open_time).slice(0,5))) +
           " – " +
           label12(toMin(String(cfg.close_time).slice(0,5)));
  }

  /* ============================================================
     SCENE 3 — Party table
     ============================================================ */
  const PANCAKE_IMG = "https://res.cloudinary.com/dksohsy0i/image/upload/v1777470487/single_pancake_idjjli.png";

  function buildPartyTable() {
    const table = form.querySelector("[data-party-table]");
    if (!table) return;
    table.innerHTML = "";

    const count = Math.min(state.guests, 10);
    for (let i = 0; i < count; i++) {
      const img = document.createElement("img");
      img.className = "plate";
      img.src = PANCAKE_IMG;
      img.alt = "";
      img.loading = "lazy";
      table.appendChild(img);
    }

    // Restore span if an inline input is currently active (click-to-edit)
    const countEl = form.querySelector("[data-party-count]");
    if (countEl) {
      if (countEl.tagName === "INPUT") {
        const span = document.createElement("span");
        span.className = "party-count";
        span.setAttribute("data-party-count", "");
        span.textContent = state.guests;
        countEl.replaceWith(span);
      } else {
        countEl.textContent = state.guests;
      }
    }
  }

  form.addEventListener("click", e => {
    const btn = e.target.closest("[data-guests-change]");
    if (!btn) return;
    const delta = parseInt(btn.dataset.guestsChange, 10);
    state.guests = Math.max(1, Math.min(Math.min(12, maxParty()), state.guests + delta));
    buildPartyTable();
    clampKids();   // стільчиків не може бути більше, ніж гостей
  });

  /* ── Guest count: click the number to type a custom value ── */
  form.addEventListener("click", e => {
    const countEl = e.target.closest("[data-party-count]");
    if (!countEl || countEl.tagName === "INPUT") return;

    // Swap span → input
    const input = document.createElement("input");
    input.type      = "number";
    input.min       = "1";
    input.max       = String(maxParty());   // у барі — не більше 8
    input.value     = state.guests;
    input.className = "party-count-input";
    input.setAttribute("data-party-count", "");
    countEl.replaceWith(input);
    input.select();

    function commit() {
      const val = parseInt(input.value, 10);
      state.guests = isNaN(val) ? state.guests : Math.max(1, Math.min(maxParty(), val));
      buildPartyTable(); // rebuilds display span + pancakes
      clampKids();       // стільчиків не може бути більше, ніж гостей
    }

    /* Обмежуємо вже під час набору — щоб стан був правильний навіть якщо
       поле так і не втратить фокус (напр. відправка з клавіатури). */
    input.addEventListener("input", () => {
      const val = parseInt(input.value, 10);
      if (isNaN(val)) return;
      const capped = Math.max(1, Math.min(maxParty(), val));
      state.guests = capped;
      if (val > maxParty()) input.value = capped;
    });

    input.addEventListener("blur",    commit, { once: true });
    input.addEventListener("keydown", ev => {
      if (ev.key === "Enter")  { input.blur(); }
      if (ev.key === "Escape") { input.value = state.guests; input.blur(); }
    });
  });

  /* ============================================================
     SCENE 4 — Phone keypad + direct typing
     ============================================================ */

  /* Format state.phone digits into "555–555–5555" display string */
  function formatPhone(d) {
    if (d.length === 0)      return "";
    if (d.length <= 3)       return d;
    if (d.length <= 6)       return d.slice(0,3) + "–" + d.slice(3);
    return d.slice(0,3) + "–" + d.slice(3,6) + "–" + d.slice(6);
  }

  function updatePhoneDisplay() {
    const display = form.querySelector("[data-phone-display]");
    if (!display) return;
    const formatted = formatPhone(state.phone);
    if (display.tagName === "INPUT") {
      // Only reformat when the field is not focused (don't stomp user's cursor)
      if (document.activeElement !== display) {
        display.value = formatted;
        display.placeholder = "_ _ _–_ _ _ _";
      }
    } else {
      display.textContent = formatted || "_ _ _–_ _ _ _";
    }
  }

  /* Replace the static [data-phone-display] span with a real <input> so users
     can type directly instead of (or alongside) tapping the keypad. */
  function setupPhoneInput() {
    const span = form.querySelector("[data-phone-display]");
    if (!span || span.tagName === "INPUT") return;

    const input = document.createElement("input");
    input.type         = "tel";
    input.className    = "phone-number phone-number--editable";
    input.placeholder  = "_ _ _–_ _ _ _";
    input.maxLength    = 13; // "555–555–5555" = 12 chars + 1 slack
    input.autocomplete = "tel";
    input.setAttribute("data-phone-display", "");
    span.replaceWith(input);

    input.addEventListener("input", () => {
      // Strip everything except digits and clamp to 10
      const digits = input.value.replace(/\D/g, "").slice(0, 10);
      state.phone = digits;
      // Reformat value, preserve cursor position at end
      const formatted = formatPhone(digits);
      input.value = formatted;
    });

    // On blur, ensure the display is in sync
    input.addEventListener("blur", updatePhoneDisplay);

    // Make the whole phone-display div a click target that focuses the input
    const wrap = input.closest(".phone-display");
    if (wrap) wrap.style.cursor = "text";
  }

  /* Keypad clicks — update state AND the direct input */
  form.addEventListener("click", e => {
    const key = e.target.closest("[data-key]");
    if (!key) return;
    const k = key.dataset.key;

    if      (k === "back")  state.phone = state.phone.slice(0, -1);
    else if (k === "clear") state.phone = "";
    else if (/^\d$/.test(k) && state.phone.length < 10) {
      state.phone += k;
      key.classList.add("is-pressed");
      key.addEventListener("animationend",
        () => key.classList.remove("is-pressed"), { once: true });
    }
    updatePhoneDisplay();
  });

  /* ============================================================
     Navigation — Next / Back / Submit / Restart
     ============================================================ */
  form.addEventListener("click", e => {
    if (e.target.closest("[data-next]")) {
      const scene = form.querySelector(".reserve__scene.is-visible");
      if (!validate(state.step)) { shake(scene); return; }
      if (state.step === 2) buildPartyTable();
      /* Компанії від 10 осіб далі не йдуть — просимо зателефонувати */
      if (state.step === 3 && state.guests >= LARGE_PARTY_MIN) {
        showLargePartyScene();
        return;
      }
      goTo(state.step + 1);
    }

    if (e.target.closest("[data-prev]")) {
      const scene = form.querySelector(".reserve__scene.is-visible");
      /* З екрана "зателефонуйте" — назад до вибору кількості гостей */
      if (scene && scene.dataset.scene === "large-party") { goTo(3); return; }
      if (state.step > 1) goTo(state.step - 1);
    }

    if (e.target.closest("[data-restart]")) {
      Object.assign(state, { step:1, name:"", date:"", time:"", guests:2, phone:"", email:"", notes:"" });
      const nameIn = form.querySelector("#r-name");
      if (nameIn) nameIn.value = "";
      const emailIn = form.querySelector("#r-email");
      if (emailIn) emailIn.value = "";
      const notesIn = form.querySelector("#r-notes");
      if (notesIn) notesIn.value = "";
      form.querySelectorAll(".chip").forEach(c => c.classList.remove("is-active"));
      const timeRow = form.querySelector("[data-picker='time']");
      if (timeRow) timeRow.style.display = "none";
      const customWrap = form.querySelector(".custom-time-wrap");
      if (customWrap) customWrap.style.display = "none";
      const customInput = form.querySelector("#customTime");
      if (customInput) customInput.value = "";
      updatePhoneDisplay();
      buildPartyTable();
      goTo(1);
    }
  });

  /* ---------- Submit ---------- */
  form.addEventListener("submit", async e => {
    e.preventDefault();
    // Notes are optional — no validation needed
    state.notes = form.querySelector("#r-notes")?.value.trim() || "";

    // Disable submit button while saving
    const submitBtn = form.querySelector('[type="submit"]');
    if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = "Booking…"; }

    /* Save through the Edge Function — it re-checks capacity server-side,
       so two people booking the last seats at once can't both succeed. */
    let saved = null;
    try {
      const res = await fetch(FN_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": window._nhopKey || "",
          "Authorization": "Bearer " + (window._nhopKey || "")
        },
        body: JSON.stringify({
          name:  state.name,
          phone: state.phone,
          email: state.email,
          date:  state.date,
          time:  state.time,
          guests: state.guests,
          adults: Math.max(0, state.guests - state.kids),
          kids_highchair: state.kids,
          highchairs: state.kids,
          zone:  state.zone,
          notes: state.notes
        })
      });
      saved = await res.json();
    } catch (err) {
      console.error("[NHOP] reservation request failed:", err);
    }

    if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = "Book my table →"; }

    /* Не вдалося — повертаємо на крок дати/часу з поясненням */
    if (!saved || !saved.ok) {
      const scene2 = form.querySelector("[data-scene='2']");
      const note   = form.querySelector("[data-avail-note]");
      const msgs = {
        no_availability: `Sorry — ${state.guests} seats are no longer available at that time. Please pick another time below.`,
        outside_hours:   "We're closed at that time. Please pick a time within our opening hours.",
        date_out_of_range: "That date is outside our booking window. Please pick another day.",
        party_too_large: `For parties over ${cfg.max_party_online}, please call us at (843) 448-6149.`,
        zone_unavailable: "That seating area isn't bookable online right now."
      };
      const msg = msgs[saved && saved.error] || "Something went wrong. Please try again, or call (843) 448-6149.";
      goTo(2);
      await loadDayLoad();
      paintAvailability();
      if (note) { note.hidden = false; note.className = "avail-note is-error"; note.textContent = msg; }
      if (scene2) shake(scene2);
      return;
    }

    const [h, m] = state.time.split(":").map(Number);
    const ampm   = h >= 12 ? "PM" : "AM";
    const h12    = ((h + 11) % 12) + 1;
    const timeStr = `${h12}:${String(m).padStart(2,"0")} ${ampm}`;
    const dateStr = new Date(state.date + "T12:00:00")
      .toLocaleDateString("en-US", { weekday:"short", month:"short", day:"numeric" });

    const nameEl  = form.querySelector("[data-confirm='name']");
    const metaEl  = form.querySelector("[data-confirm='meta']");
    const emailEl = form.querySelector("[data-confirm='email']");
    if (nameEl)  nameEl.textContent  = state.name;
    if (metaEl)  metaEl.textContent  =
      `${state.guests} ${state.guests === 1 ? "guest" : "guests"} · ${dateStr} at ${timeStr}`;
    if (emailEl) emailEl.textContent = state.email;

    goTo("done");
  });

  /* ============================================================
     SCENE 2 — Calendar picker: rebuilds the 7-day row
     centred ±3 days around the selected date.
     ============================================================ */
  const calPicker = form.querySelector("#calPicker");
  if (calPicker) {
    const _iso = d => d.getFullYear() + '-' +
      String(d.getMonth() + 1).padStart(2, '0') + '-' +
      String(d.getDate()).padStart(2, '0');
    const _t = new Date();
    calPicker.min = _iso(_t);
    /* Верхня межа — горизонт бронювання з налаштувань. Інакше гість міг
       обрати дату через півроку і дізнатись про відмову лише в кінці форми. */
    window.__nhopSetCalMax = () => {
      const max = new Date();
      max.setDate(max.getDate() + (cfg.horizon_days || 30));
      calPicker.max = _iso(max);
    };
    window.__nhopSetCalMax();

    /* Open the native date picker.
       - Touch (iOS/Android): the input sits on top of the button with
         pointer-events:auto, so a physical tap opens the native picker by
         default — the most reliable path on iOS, where showPicker() on a
         hidden input is flaky. Don't also call showPicker() there or it can
         double-fire.
       - Desktop: a plain click on an opacity:0 date input won't open the
         picker, so force it with showPicker(). Listen on BOTH the input and
         the wrapping button so any click on "Other dates" works regardless of
         which element the gesture lands on (the input nested in a <button> is
         invalid HTML that some engines hit-test inconsistently). */
    const isCoarse = window.matchMedia("(pointer: coarse)").matches;
    const openPicker = () => {
      if (isCoarse) return; // touch: native tap already handles it
      try { calPicker.showPicker(); } catch (_) { /* unsupported — native click opens it */ }
    };
    calPicker.addEventListener("click", openPicker);
    const calBtn = calPicker.closest(".cal-btn-wrap");
    if (calBtn) calBtn.addEventListener("click", openPicker);

    calPicker.addEventListener("change", () => {
      const iso = calPicker.value;
      if (!iso) return;

      // Compute window start: centre selected date in the visible window
      const selected  = new Date(iso + "T12:00:00");
      const half      = Math.floor(DAY_COUNT() / 2); // 2 on mobile, 3 on desktop
      const start     = new Date(selected);
      start.setDate(selected.getDate() - half);

      // Rebuild the 7-day row around the selected date
      buildDayChips(start);

      // Activate the selected date chip (it is guaranteed to exist after rebuild)
      const dayRow = form.querySelector("[data-picker='day']");
      const chip   = dayRow?.querySelector(`[data-date="${iso}"]`);
      dayRow?.querySelectorAll(".chip").forEach(c => c.classList.remove("is-active"));
      if (chip) {
        chip.classList.add("is-active");
        state.date = iso;
      }

      // Reveal time row + custom input, reset time selection
      const timeRow = form.querySelector("[data-picker='time']");
      if (timeRow) timeRow.style.display = "grid";   // grid — щоб слоти лягли рівною сіткою
      const customWrap = form.querySelector(".custom-time-wrap");
      if (customWrap) customWrap.style.display = "flex";
      state.time = "";
      timeRow?.querySelectorAll(".chip").forEach(c => c.classList.remove("is-active"));
      const customInput = form.querySelector("#customTime");
      if (customInput) customInput.value = "";

      calPicker.value = ""; // reset so same date can be re-picked

      // Availability for the picked day
      loadDayLoad().then(paintAvailability);
    });
  }

  /* ---------- Init ---------- */
  buildDayChips();         // 5 or 7 days from today depending on screen width
  buildCustomTimeInput();  // inject custom-time row into .date-picker
  buildTimeChips();        // hourly chips from the restaurant's opening hours
  setupPhoneInput();       // make phone display directly editable
  buildPartyTable();
  updatePhoneDisplay();
  goTo(1);

  /* Load live settings, then rebuild the time chips with the real hours */
  loadConfig().then(() => {
    buildTimeChips();
    const ci = form.querySelector("#customTime");
    if (ci) {
      ci.min = String(cfg.open_time).slice(0,5);
      ci.max = String(cfg.close_time).slice(0,5);
      ci.step = String(cfg.slot_step_min * 60);
    }
    /* Горизонт бронювання міг змінитись в адмінці — оновлюємо межу календаря */
    if (window.__nhopSetCalMax) window.__nhopSetCalMax();
  });

  // Rebuild day chips when screen rotates / resizes (portrait ↔ landscape)
  let _lastDayCount = DAY_COUNT();
  window.addEventListener("resize", () => {
    const count = DAY_COUNT();
    if (count !== _lastDayCount) {
      _lastDayCount = count;
      buildDayChips(); // rebuild with new count; preserves active selection if visible
    }
  }, { passive: true });

  // Mobile keyboard: scroll form into view only on the first keyboard open per
  // step, and only if the form-side top is actually below the visible viewport.
  // Avoids the aggressive jump that fired on every visualViewport resize event.
  if (window.visualViewport) {
    const formSide = form.closest(".reserve__form-side");
    let keyboardOpen = false;

    window.visualViewport.addEventListener("resize", () => {
      const vvHeight = window.visualViewport.height;
      const nowOpen  = vvHeight < window.innerHeight * 0.75;

      if (nowOpen && !keyboardOpen && formSide && form.contains(document.activeElement)) {
        keyboardOpen = true;
        // Only scroll if the form-side top is not already near the viewport top
        setTimeout(() => {
          const formTop = formSide.getBoundingClientRect().top;
          if (formTop > 48) {
            // Form is below the safe zone — scroll it into view gently
            const top = formSide.getBoundingClientRect().top + window.scrollY - 16;
            window.scrollTo({ top, behavior: "smooth" });
          }
        }, 120);
      } else if (!nowOpen) {
        keyboardOpen = false;
      }
    }, { passive: true });
  }

})();
