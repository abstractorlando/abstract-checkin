/* Abstract Orlando booking form: step-by-step funnel tracking.
 *
 * Loaded by book.html with one line, placed just before </body>:
 *     <script src="funnel-tracking.js"></script>
 *
 * It only watches the page: which card the guest reached, which field they touched, which error message
 * they were shown, and where they left. It never reads names, phone numbers, emails or card details.
 *
 * GA4 event names are numbered so they sort in funnel order in any report:
 *   bk_10_form_loaded        form opened and open days were shown
 *   bk_20_day_picked         picked a day on the calendar (bk_21_day_changed = picked a different day afterwards)
 *   bk_30_time_picked        picked a time (bk_31_time_changed = picked a different time afterwards)
 *   bk_35_size_changed       used the + or - on party size
 *   bk_38_visit_continue     tapped Continue on step 1 (new with the 3-step form, Nov 2026)
 *   bk_40_details_started    touched any field in "Your details"
 *   bk_41_name (full name field, 3-step form)  bk_43_phone  bk_44_email  bk_45_artist_names  bk_46_addon  bk_47_note
 *   (bk_41_first_name / bk_42_last_name were the old form's separate name fields)
 *   bk_50_continue_tapped    tapped Continue
 *   bk_55_payment_shown      card form was shown (hold placed)
 *   payment_card_complete    card fields filled in           (existing event name)
 *   bk_60_agree_checked      agreed to the cancellation policy (since Dec 2026: tapped "Agree & confirm")
 *   add_payment_info         tapped Confirm / Book            (existing event name)
 *   bk_65_back_to_details    tapped Back from the card step
 *   bk_99_booked_screen      saw the "You're booked" screen
 *   bk_err_*                 an error the guest was shown (no_day_time, name, phone, email, artist_names, plus1,
 *                            giftory, slot_filled, hold_failed, agree_missing, no_open_days, availability)
 *   payment_error            card problem, with a "reason" parameter  (existing event name)
 *   hold_expired             the 10-minute hold ran out               (existing event name)
 *   bk_exit_after_<step>     the guest left or switched away after reaching <step> (a guest who comes back
 *                            and finishes is still counted here, so compare with purchases)
*
 * Also (Dec 2026): the same visit's steps go to our own Sheet ("Funnel" tab, see Funnel.gs in Apps Script) with a
 * random visit id, device type and source (utm tags / ad click / referrer). No names, phones, emails or card details.
 */
(function () {
  'use strict';
  try {
    var q = new URLSearchParams(location.search);
    // "manage my booking" and "lock in your spot" pages are not part of this funnel
    if (q.get('b') && q.get('t')) return;

    var EMB = window.parent !== window;
    var g = function (id) { return document.getElementById(id); };
    var closest = function (el, sel) { return el && el.closest ? el.closest(sel) : null; };

    function partySize() {
      try { return typeof size === 'number' ? size : undefined; } catch (e) { return undefined; }
    }

    /* Send one GA4 event. Inside the website the page above forwards it; opened on its own, GA4 is called here. */
    function send(event, params) {
      try {
        params = Object.assign({ party_size: partySize() }, params || {});
        Object.keys(params).forEach(function (k) { if (params[k] === undefined) delete params[k]; });
        if (EMB) parent.postMessage({ ao: 'track', name: 'ga', d: { event: event, params: params } }, '*');
        else if (window.gtag) window.gtag('event', event, params);
      } catch (e) {}
    }

    /* ---------- our own funnel log (Funnel tab in the Sheet, Dec 2026) ----------
       One random id per visit, device type, and where the visit came from. No names, phones or emails. */
    var FA = (function () {
      var fid = '';
      try { if (q.get('done')) fid = sessionStorage.getItem('ao_fid') || ''; } catch (e) {}   // back from a bank check: same visit
      if (!fid) fid = 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
      try { sessionStorage.setItem('ao_fid', fid); } catch (e) {}
      var ua = navigator.userAgent || '', w = Math.min(screen.width || 0, screen.height || 0) || window.innerWidth;
      var dev = /iPad|Tablet/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua)) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? 'tablet'
        : /Mobi|iPhone|Android/i.test(ua) || w < 600 ? 'mobile' : 'desktop';
      var src = q.get('utm_source') || '', med = q.get('utm_medium') || '', camp = q.get('utm_campaign') || '';
      var click = q.get('gclid') || q.get('gbraid') || q.get('wbraid') ? 'google' : q.get('fbclid') ? 'meta' : q.get('msclkid') ? 'microsoft' : '';
      if (!src && click) { src = click; med = med || 'cpc'; }
      if (!src) {
        if (EMB) src = 'website (not passed)';
        else { var ref = ''; try { ref = document.referrer ? new URL(document.referrer).hostname.replace(/^www\./, '') : ''; } catch (e) {} src = ref && ref !== location.hostname ? ref : 'direct'; }
      }
      return { fid: fid, dev: dev, src: src, med: med, camp: camp, click: click, emb: EMB ? 1 : 0 };
    })();
    window.AO_FA = FA;   // book.html sends this with the hold, so the Pending row links to this visit
    var SQ = [], STIMER = null, SMAX = 0, SDONE = {};
    function sflush(beacon) {
      clearTimeout(STIMER); STIMER = null;
      if (!SQ.length || typeof API_URL === 'undefined') return;
      var body = JSON.stringify({ public: true, fn: 'funnel', args: [SQ.splice(0, 25), FA] });
      try {
        if (beacon && navigator.sendBeacon && navigator.sendBeacon(API_URL, body)) return;
        fetch(API_URL, { method: 'POST', body: body, credentials: 'omit', keepalive: true }).catch(function () {});
      } catch (e) {}
    }
    /* ev: start, s1_done, s2_started, s2_done, card_complete, book_tapped, hold_expired, err, exit */
    var SSTEP = { start: 1, s1_done: 2, s2_started: 3, s2_done: 4, card_complete: 6, book_tapped: 7 };
    function slog(ev, extra) {
      try {
        if (SSTEP[ev]) { if (SDONE[ev]) return; SDONE[ev] = 1; if (ev !== 'start' && !SDONE.start) slog('start'); SMAX = Math.max(SMAX, SSTEP[ev]); }
        SQ.push(Object.assign({ ev: ev, at: Date.now(), size: partySize() }, extra || {}));
        if (!STIMER) STIMER = setTimeout(function () { sflush(false); }, 4000);
      } catch (e) {}
    }

    var seen = {};      // steps already reported once
    var last = null;    // the furthest-moving step the guest most recently reached
    var done = false;   // reached the confirmed screen

    /* Report a step. key looks like '20_day_picked'. Each step is reported once unless opts.repeat is set. */
    function step(key, opts) {
      opts = opts || {};
      if (!opts.repeat && seen[key]) return;
      seen[key] = 1;
      if (!opts.noLast) last = key;
      send(opts.event || ('bk_' + key), opts.params);
    }

    /* Report an error the guest was shown (at most 3 of each kind per visit). */
    var errCount = {};
    function err(what) {
      errCount[what] = (errCount[what] || 0) + 1;
      if (errCount[what] <= 3) send('bk_err_' + what);
      if (errCount[what] <= 2 && what !== 'no_open_days' && what !== 'availability') slog('err', { what: what });
    }

    /* ---------- days and times (3-step form: month calendar in #calWrap, times in #times) ---------- */
    var cal = g('calWrap');
    if (cal) {
      var checkDays = function () {
        if (cal.querySelector('button[data-d]')) step('10_form_loaded');
        var c = cal.querySelector('.closed');
        if (c) err(/No open times/i.test(c.textContent) ? 'no_open_days' : 'availability');
      };
      new MutationObserver(checkDays).observe(cal, { childList: true, subtree: true });
      checkDays();
    }
    // day and time taps are caught on the document (capture phase), because the page redraws
    // the calendar and the time buttons right after each tap
    function dayOrTime(e) {
      var d = closest(e.target, '#calWrap button[data-d]');
      if (d && !d.disabled) {
        slog('start');
        if (seen['20_day_picked']) { var n = (errCount._dc = (errCount._dc || 0) + 1); if (n <= 5) send('bk_21_day_changed'); }
        else step('20_day_picked');
        return;
      }
      var t = closest(e.target, '#times .time');
      if (t && !t.disabled) {
        slog('start');
        if (seen['30_time_picked']) { var m = (errCount._tc = (errCount._tc || 0) + 1); if (m <= 5) send('bk_31_time_changed'); }
        else step('30_time_picked');
      }
    }
    document.addEventListener('click', dayOrTime, true);

    /* ---------- clicks (capture phase, so we see the button before the page's own handler disables it) ---------- */
    document.addEventListener('click', function (e) {
      var b = closest(e.target, 'button');
      if (!b || b.disabled) return;

      if (b.id === 'plus' || b.id === 'minus') {
        setTimeout(function () { step('35_size_changed'); slog('start'); }, 0);   // wait so party_size shows the new number
      }
      if (b.id === 'next1') { step('38_visit_continue', { repeat: true }); slog('s1_done'); }                       // step 1 Continue (day + time + size picked)
      if (b.id === 'toPay') { sweepFields(); step('50_continue_tapped', { repeat: true }); slog('s2_done'); }
      if (b.id === 'back') step('65_back_to_details', { repeat: true });
      if (b.id === 'book') {
        var a = g('agree');
        if (a && !a.checked) { err('agree_missing'); return; }
        // Dec 2026: no checkbox any more. Tapping "Agree & confirm" is the agreement, so the funnel step still fills in.
        if (a && a.hidden) step('60_agree_checked');
        var guests = partySize() || 1;
        var per = (typeof AVG_SPEND_PER_GUEST === 'number') ? AVG_SPEND_PER_GUEST : 100;
        step('70_book_tapped', { event: 'add_payment_info', repeat: true, params: { currency: 'USD', value: guests * per } });
        slog('book_tapped'); sflush(false);
      }
    }, true);

    /* ---------- details fields: first touch of each ---------- */
    var FIELD = { name: '41_name', first: '41_first_name', last: '42_last_name', cc: '43_phone', phone: '43_phone', email: '44_email', note: '47_note' };
    function touched(t) {
      if (!t) return;
      var k = t.id ? FIELD[t.id] : null;
      if (!k && closest(t, '#guestNames')) k = '45_artist_names';
      if (!k) return;
      step('40_details_started');
      step(k);
      slog('s2_started');
    }
    // a tap into the field, typing, or the browser's autofill filling it in (autofill never taps the other fields)
    document.addEventListener('focusin', function (e) { touched(e.target); });
    document.addEventListener('input', function (e) { touched(e.target); });
    document.addEventListener('change', function (e) { touched(e.target); });
    // safety net: when Continue is tapped, count every field that has something in it
    function sweepFields() {
      Object.keys(FIELD).forEach(function (id) {
        var el = g(id);
        if (el && id !== 'cc' && String(el.value || '').trim()) touched(el);
      });
      var gn = document.querySelectorAll('#guestNames input');
      for (var i = 0; i < gn.length; i++) { if (String(gn[i].value || '').trim()) { touched(gn[i]); break; } }
    }

    var addons = g('addons');
    if (addons) addons.addEventListener('change', function (e) {
      if (e.target && e.target.type === 'checkbox') step('46_addon', { repeat: true, params: { checked: e.target.checked ? 1 : 0 } });
    });

    /* ---------- errors on the details card ---------- */
    var e1 = g('err1');
    if (e1) new MutationObserver(function () {
      var t = (e1.textContent || '').trim();
      if (!t) return;
      err(/pick a day and time/i.test(t) ? 'no_day_time'
        : /first and last name/i.test(t) ? 'name'
        : /mobile number/i.test(t) ? 'phone'
        : /email/i.test(t) ? 'email'
        : /first name of everyone/i.test(t) ? 'artist_names'
        : /PLUS1/i.test(t) ? 'plus1'
        : /voucher|passcode/i.test(t) ? 'giftory'
        : /filled|left|full/i.test(t) ? 'slot_filled'
        : 'hold_failed');
    }).observe(e1, { childList: true, characterData: true, subtree: true });

    /* ---------- card step ---------- */
    // 3-step form: the card step is screen 3 (#s3). The old form showed/hid #payCard instead; both are watched.
    ['s3', 'payCard'].forEach(function (id) {
      var el = g(id);
      if (el) new MutationObserver(function () {
        if (!el.classList.contains('hide') && !el.closest('.hide')) step('55_payment_shown');
      }).observe(el, { attributes: true, attributeFilter: ['class'] });
    });

    var agree = g('agree');
    if (agree) agree.addEventListener('change', function () { if (agree.checked) step('60_agree_checked'); });

    var tm = g('timer'), wasOut = false;
    if (tm) new MutationObserver(function () {
      var out = tm.classList.contains('out');
      if (out && !wasOut) { step('57_hold_expired', { event: 'hold_expired', repeat: true }); slog('hold_expired'); }
      wasOut = out;
    }).observe(tm, { attributes: true, attributeFilter: ['class'] });

    var e2 = g('err2');
    if (e2) new MutationObserver(function () {
      var t = (e2.textContent || '').trim();
      // ignore blanks, progress text, instructions, and the "tick the box" nudge (counted as bk_err_agree_missing)
      if (!t || /^Booking/i.test(t) || /^Enter a different/i.test(t) || /check the box/i.test(t)) return;
      var why = /sparkling wine/i.test(t) ? 'wine_declined'
        : /can.?t be used to hold/i.test(t) ? 'prepaid_card'
        : /hold (has )?(ended|expired)|HOLD_EXPIRED/i.test(t) ? 'hold_expired'
        : /insufficient/i.test(t) ? 'insufficient_funds'
        : /declined/i.test(t) ? 'card_declined'
        : /has expired/i.test(t) ? 'expired_card'
        : /incomplete|invalid|in the past|security code|postal|zip/i.test(t) ? 'incomplete_card'
        : 'other';
      send('payment_error', { reason: why });
      slog('err', { what: 'card_' + why });
    }).observe(e2, { childList: true, characterData: true, subtree: true });

    /* "card fields filled in": the card form lives inside Stripe, so listen on Stripe's own change event.
       Two independent hooks are used (one when the card form is created, one right after the page mounts it);
       a short guard makes sure the step is only counted once per card form. */
    var lastCardAt = 0;
    function hookCard(p) {
      if (!p || !p.on || p.__aoHooked) return;
      try { p.__aoHooked = true; } catch (e) {}
      var sent = false;   // once per card form
      p.on('change', function (ev) {
        if (!ev || !ev.complete || sent) return;
        sent = true;
        var now = Date.now();
        if (now - lastCardAt < 3000) return;
        lastCardAt = now;
        step('56_card_complete', { event: 'payment_card_complete', repeat: true });
        slog('card_complete');
      });
    }

    // hook 1: the page's own mountCard() builds the card form; look it up as soon as it finishes
    if (typeof window.mountCard === 'function' && !window.mountCard.__aoWrapped) {
      var origMount = window.mountCard;
      var wrappedMount = function () {
        var out = origMount.apply(this, arguments);
        try {
          var pe = (typeof elements !== 'undefined' && elements && elements.getElement) ? elements.getElement('payment') : null;
          hookCard(pe);
        } catch (e) {}
        return out;
      };
      wrappedMount.__aoWrapped = true;
      window.mountCard = wrappedMount;
    }

    // hook 2: wrap Stripe so any payment form created is hooked at creation
    if (window.Stripe && !window.Stripe.__aoTracked) {
      var OrigStripe = window.Stripe;
      var Wrapped = function () {
        var s = OrigStripe.apply(this, arguments);
        try {
          var origElements = s.elements;
          s.elements = function () {
            var els = origElements.apply(s, arguments);
            var origCreate = els.create;
            els.create = function (type) {
              var p = origCreate.apply(els, arguments);
              if (type === 'payment') hookCard(p);
              return p;
            };
            return els;
          };
        } catch (e) {}
        return s;
      };
      try { Object.assign(Wrapped, OrigStripe); } catch (e) {}
      Wrapped.__aoTracked = true;
      try { window.Stripe = Wrapped; } catch (e) {}
    }

    /* ---------- finished, and leaving ---------- */
    var cf = g('confirmed');
    if (cf) new MutationObserver(function () {
      if (!cf.classList.contains('hide')) { done = true; step('99_booked_screen'); sflush(false); }
    }).observe(cf, { attributes: true, attributeFilter: ['class'] });

    var exitFor = null;
    var sExitAt = -1;
    function leaving() {
      if (!done && SDONE.start && sExitAt !== SMAX) { sExitAt = SMAX; slog('exit', { step: Math.max(SMAX, seen['55_payment_shown'] ? 5 : 0) }); }
      sflush(true);
      if (done || !last || exitFor === last) return;
      exitFor = last;
      send('bk_exit_after_' + last);
    }
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') leaving(); });
    window.addEventListener('pagehide', leaving);
  } catch (e) { /* tracking must never get in the way of booking */ }
})();
