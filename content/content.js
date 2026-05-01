// TabShift -- Content Script v6: Multi-Container Scroll Engine
// Re-injection safe: IIFE with __tabShiftDestroy cleanup hook.
// Scrolls ALL independently scrollable containers simultaneously.
(function () {
  'use strict';
  if (typeof window.__tabShiftDestroy === 'function') {
    try { window.__tabShiftDestroy(); } catch (e) {}
  }
  var scrollTimer = null, scrollSpeed = 0, isScrolling = false, ticksSinceStart = 0;
  var visListener = null, msgListener = null;
  var scrollTargets = [];   // [{el}] -- all containers being scrolled
  var windowScrolls = false; // true if window.scrollBy causes scrollY change

  // ------------------------------------------------------------------
  // Find ALL scrollable containers on the page.
  // Prefers explicit overflow:scroll/auto/overlay; falls back to hidden.
  // ------------------------------------------------------------------
  function findAllScrollEls() {
    var all = document.querySelectorAll('*');
    var explicit = [], hidden = [];
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (el === document.documentElement || el === document.body) continue;
      if (el.scrollHeight - el.clientHeight < 50) continue;
      var rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      var oy = window.getComputedStyle(el).overflowY;
      if (oy === 'auto' || oy === 'scroll' || oy === 'overlay') {
        explicit.push(el);
      } else if (oy === 'hidden') {
        hidden.push(el);
      }
    }
    // Prefer explicit scroll containers over hidden-overflow probing
    if (explicit.length > 0) return deduplicateContainers(explicit);
    // Fallback: probe hidden containers (some apps hide the overflow but still scroll)
    var candidates = [];
    for (var j = 0; j < hidden.length; j++) {
      var orig = hidden[j].scrollTop;
      hidden[j].scrollTop = orig + 1;
      if (hidden[j].scrollTop !== orig) {
        hidden[j].scrollTop = orig;
        candidates.push(hidden[j]);
      } else {
        hidden[j].scrollTop = orig;
      }
    }
    return deduplicateContainers(candidates);
  }

  // Remove ancestor containers -- keep only leaf/innermost scroll containers
  function deduplicateContainers(els) {
    if (els.length <= 1) return els;
    var final = [];
    for (var a = 0; a < els.length; a++) {
      var isAncestor = false;
      for (var b = 0; b < els.length; b++) {
        if (a !== b && els[a].contains(els[b])) { isAncestor = true; break; }
      }
      if (!isAncestor) final.push(els[a]);
    }
    return final;
  }

  // ------------------------------------------------------------------
  // Scroll all targets by pxPerTick; loop each independently
  // ------------------------------------------------------------------
  function tickScroll(pxPerTick) {
    var didScroll = false;
    for (var i = 0; i < scrollTargets.length; i++) {
      var el = scrollTargets[i].el;
      var atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 10;
      if (atBottom) { el.scrollTop = 0; } else { el.scrollTop += pxPerTick; }
      didScroll = true;
    }
    if (windowScrolls) {
      var doc = document.documentElement;
      var winAtBottom = (window.scrollY || doc.scrollTop) + window.innerHeight >= doc.scrollHeight - 10;
      if (winAtBottom) { window.scrollTo(0, 0); doc.scrollTop = 0; }
      else { window.scrollBy(0, pxPerTick); }
      didScroll = true;
    }
    // Last resort: dispatch WheelEvent at center of viewport
    if (!didScroll) {
      var cx = window.innerWidth / 2, cy = window.innerHeight / 2;
      var target = document.elementFromPoint(cx, cy) || document.body;
      target.dispatchEvent(new WheelEvent('wheel', {
        bubbles: true, cancelable: true,
        deltaY: pxPerTick, deltaMode: WheelEvent.DOM_DELTA_PIXEL,
        clientX: cx, clientY: cy
      }));
    }
  }

  function stopScroll() {
    if (scrollTimer) { clearInterval(scrollTimer); scrollTimer = null; }
    isScrolling = false;
    ticksSinceStart = 0;
    scrollTargets = [];
    windowScrolls = false;
  }

  function startScroll() {
    stopScroll();
    if (scrollSpeed <= 0) return;
    isScrolling = true;
    var pxPerTick = scrollSpeed / 20;

    // Detect containers immediately
    scrollTargets = findAllScrollEls().map(function(el) { return { el: el }; });
    var before = window.scrollY || document.documentElement.scrollTop || 0;
    window.scrollBy(0, 1);
    var after = window.scrollY || document.documentElement.scrollTop || 0;
    if (after !== before) { windowScrolls = true; window.scrollBy(0, -1); }

    scrollTimer = setInterval(function() {
      ticksSinceStart++;
      // Re-detect containers every 5 ticks (handles lazy-loaded panels)
      if (ticksSinceStart % 5 === 0) {
        var fresh = findAllScrollEls();
        if (fresh.length !== scrollTargets.length) {
          scrollTargets = fresh.map(function(el) { return { el: el }; });
        }
        if (!windowScrolls) {
          var b = window.scrollY || document.documentElement.scrollTop || 0;
          window.scrollBy(0, 1);
          var a = window.scrollY || document.documentElement.scrollTop || 0;
          if (a !== b) { windowScrolls = true; window.scrollBy(0, -1); }
        }
      }
      tickScroll(pxPerTick);
    }, 50);
  }

  // ------------------------------------------------------------------
  // Visibility: pause when tab hidden, resume when visible
  // ------------------------------------------------------------------
  visListener = function() {
    if (document.hidden) {
      if (scrollTimer) { clearInterval(scrollTimer); scrollTimer = null; }
    } else {
      if (isScrolling && !scrollTimer) startScroll();
    }
  };
  document.addEventListener('visibilitychange', visListener);

  // ------------------------------------------------------------------
  // Message handler
  // ------------------------------------------------------------------
  msgListener = function(msg) {
    if (!msg || !msg.type) return;
    if (msg.type === 'START_SCROLL') {
      scrollSpeed = msg.speed || 50;
      startScroll();
    } else if (msg.type === 'STOP_SCROLL') {
      scrollSpeed = 0;
      stopScroll();
    } else if (msg.type === 'SET_SPEED') {
      scrollSpeed = msg.speed || 0;
      if (scrollSpeed > 0) { stopScroll(); startScroll(); }
      else stopScroll();
    } else if (msg.type === 'PING') {
      // no-op, just to check if content script is alive
    }
  };
  chrome.runtime.onMessage.addListener(msgListener);

  // ------------------------------------------------------------------
  // Cleanup: destroy this instance if re-injected
  // ------------------------------------------------------------------
  window.__tabShiftDestroy = function() {
    stopScroll();
    if (visListener) document.removeEventListener('visibilitychange', visListener);
    if (msgListener) {
      try { chrome.runtime.onMessage.removeListener(msgListener); } catch(e) {}
    }
    window.__tabShiftDestroy = null;
    visListener = null;
    msgListener = null;
  };

})();
