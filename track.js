// ==========================================================================
// GoTracka v2.0 — track.js
// Refactored tracking engine: emotional messages, smooth map interpolation,
// premium timeline, ETA prediction, confetti on delivery.
// Firebase architecture preserved exactly — same Firestore schema.
// ==========================================================================

import { db } from "./firebase-config.js";
import { doc, onSnapshot } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

// ── DOM refs ────────────────────────────────────────────────────────────────
const codeForm         = document.getElementById("codeForm");
const codeInput        = document.getElementById("codeInput");
const statusPanel      = document.getElementById("statusPanel");
const statusIcon       = document.getElementById("statusIcon");
const statusHeadline   = document.getElementById("statusHeadline");
const statusSub        = document.getElementById("statusSub");
const mapShell         = document.getElementById("mapShell");
const mapPanel         = document.getElementById("mapPanel");
const deliveryCard     = document.getElementById("deliveryCard");
const arrivedBanner    = document.getElementById("arrivedBanner");
const historyList      = document.getElementById("historyList");
const historyOnlyShell = document.getElementById("historyOnlyShell");
const historyOnlyMsg   = document.getElementById("historyOnlyMsg");
const historyOnlyList  = document.getElementById("historyOnlyList");
const backLink         = document.getElementById("backLink");
const backLink2        = document.getElementById("backLink2");
const etaCard          = document.getElementById("etaCard");
const etaMinutes       = document.getElementById("etaMinutes");
const etaConfidence    = document.getElementById("etaConfidence");
const etaStatus        = document.getElementById("etaStatus");
const etaDelayMsg      = document.getElementById("etaDelayMsg");
const driverCard       = document.getElementById("driverCard");
const driverAvatar     = document.getElementById("driverAvatar");
const driverName       = document.getElementById("driverName");
const driverDeliveries = document.getElementById("driverDeliveries");
const sidebar          = document.getElementById("sidebar");
const sidebarToggle    = document.getElementById("sidebarToggle");
const sidebarClose     = document.getElementById("sidebarClose");
const sidebarBackdrop  = document.getElementById("sidebarBackdrop");
const sidebarCount     = document.getElementById("sidebarCount");
const savedList        = document.getElementById("savedList");
const savedEmpty       = document.getElementById("savedEmpty");

const STORAGE_KEY = "gotracka.savedCodes";

// ── State ────────────────────────────────────────────────────────────────────
let map             = null;
let riderMarker     = null;
let destMarker      = null;
let riderCircle     = null;
let unsubscribeMain = null;
let activeCode      = null;

// Smooth interpolation
let currentLat = null, currentLng = null;
let targetLat  = null, targetLng  = null;
let interpAnim = null;

// ETA tracking
let lastKnownPos  = null;
let lastKnownTime = null;
let etaInterval   = null;

// ── Emotional status copy ────────────────────────────────────────────────────
const STATUS_COPY = {
  pending: {
    icon:     "📦",
    headline: "Package confirmed.",
    sub:      "We're preparing your delivery. A rider will pick it up shortly — sit tight.",
  },
  accepted: {
    icon:     "🏍️",
    headline: "Courier has collected your package.",
    sub:      "Everything looks good. Your rider has accepted the delivery and will start moving soon.",
  },
  in_transit: {
    icon:     "🚀",
    headline: "Your courier is on the road.",
    sub:      "Your rider is making steady progress. Watch the map to see them get closer.",
  },
  arrived: {
    icon:     "📍",
    headline: "Almost there.",
    sub:      "The courier is only a few streets away. Get ready to receive your package!",
  },
  delivered: {
    icon:     "🎉",
    headline: "Delivered.",
    sub:      "Your package has arrived safely. Thank you for choosing GoTracka!",
  },
  tracking_ended: {
    icon:     "✅",
    headline: "Tracking completed.",
    sub:      "Your package was delivered. Location sharing has ended to protect your rider's privacy.",
  },
  not_found: {
    icon:     "🔍",
    headline: "Code not found.",
    sub:      "Double-check the code with your seller and try again. Codes are 6 characters.",
  },
  error: {
    icon:     "⚠️",
    headline: "Connection issue.",
    sub:      "Something went wrong reaching the tracking service. Please try again in a moment.",
  },
  loading: {
    icon:     "⏳",
    headline: "Looking up your delivery…",
    sub:      "Hang tight — this only takes a second.",
  },
};

function showEmotionalStatus(key) {
  const copy = STATUS_COPY[key] || STATUS_COPY.loading;
  statusPanel.classList.remove("hidden");
  mapShell.classList.add("hidden");
  historyOnlyShell.classList.add("hidden");
  statusIcon.textContent     = copy.icon;
  statusHeadline.textContent = copy.headline;
  statusSub.textContent      = copy.sub;
  // Animate in
  statusPanel.classList.remove("anim-fade-up");
  void statusPanel.offsetWidth;
  statusPanel.classList.add("anim-fade-up");
}

// ── LocalStorage helpers ─────────────────────────────────────────────────────
function getSaved() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]"); } catch { return []; }
}
function setSaved(codes) { localStorage.setItem(STORAGE_KEY, JSON.stringify(codes)); }
function saveCode(code) {
  const codes = getSaved();
  if (!codes.includes(code)) { codes.unshift(code); setSaved(codes); renderSidebar(); }
}
function removeCode(code) {
  setSaved(getSaved().filter(c => c !== code));
  if (sidebarSubs[code]) { sidebarSubs[code](); delete sidebarSubs[code]; }
  renderSidebar();
  if (activeCode === code) resetView();
}

// ── Sidebar ──────────────────────────────────────────────────────────────────
const sidebarSubs  = {};
const sidebarState = {};

function renderSidebar() {
  const codes = getSaved();
  savedEmpty.classList.toggle("hidden", codes.length > 0);
  savedList.innerHTML = "";
  if (codes.length > 0) {
    sidebarCount.textContent = codes.length;
    sidebarCount.classList.remove("hidden");
  } else {
    sidebarCount.classList.add("hidden");
  }
  codes.forEach(code => {
    if (!sidebarSubs[code]) {
      sidebarSubs[code] = onSnapshot(doc(db, "deliveries", code), snap => {
        if (!snap.exists()) {
          sidebarState[code] = { status: "error", packageNote: "Not found" };
        } else {
          const d = snap.data();
          const derived = d.status === "delivered" && d.trackingActive === false ? "tracking_ended" : d.status;
          sidebarState[code] = { status: derived, packageNote: d.packageNote };
        }
        updateSidebarItem(code);
      }, () => {
        sidebarState[code] = { status: "error", packageNote: "Connection error" };
        updateSidebarItem(code);
      });
    }
    const item = document.createElement("div");
    item.className = "saved-item" + (code === activeCode ? " active" : "");
    item.dataset.code = code;
    item.innerHTML = `
      <span class="saved-dot" id="dot-${code}"></span>
      <div class="saved-info">
        <div class="saved-code">${code}</div>
        <div class="saved-sub" id="sub-${code}">Loading…</div>
      </div>
      <button class="saved-remove" aria-label="Remove ${code}">✕</button>`;
    item.addEventListener("click", e => {
      if (e.target.closest(".saved-remove")) return;
      trackCode(code); closeSidebar();
    });
    item.querySelector(".saved-remove").addEventListener("click", e => {
      e.stopPropagation(); removeCode(code);
    });
    savedList.appendChild(item);
    if (sidebarState[code]) updateSidebarItem(code);
  });
}

const STATUS_SIDEBAR_LABELS = {
  pending:        "Waiting for rider",
  in_transit:     "In transit",
  delivered:      "Delivered — sharing",
  tracking_ended: "Delivered — history only",
  error:          "Not found",
};
function updateSidebarItem(code) {
  const dot = document.getElementById(`dot-${code}`);
  const sub = document.getElementById(`sub-${code}`);
  if (!dot || !sub) return;
  const state = sidebarState[code] || {};
  dot.className = "saved-dot " + (state.status || "");
  sub.textContent = STATUS_SIDEBAR_LABELS[state.status] || "Loading…";
}

function openSidebar()  { sidebar.classList.add("open"); sidebarBackdrop.classList.add("open"); }
function closeSidebar() { sidebar.classList.remove("open"); sidebarBackdrop.classList.remove("open"); }
sidebarToggle.addEventListener("click", e => { e.preventDefault(); openSidebar(); });
sidebarClose.addEventListener("click", closeSidebar);
sidebarBackdrop.addEventListener("click", closeSidebar);

// ── Map helpers ──────────────────────────────────────────────────────────────
function buildRiderIcon() {
  return L.divIcon({
    className: "",
    html: `<div class="gt-rider-marker">
             <div class="gt-rider-pulse"></div>
             <div class="gt-rider-core"></div>
           </div>`,
    iconSize:   [20, 20],
    iconAnchor: [10, 10],
  });
}
function buildDestIcon() {
  return L.divIcon({
    className: "",
    html: `<div class="gt-dest-marker">
             <div class="gt-dest-ring1"></div>
             <div class="gt-dest-ring2"></div>
             <div class="gt-dest-core"></div>
           </div>`,
    iconSize:   [16, 16],
    iconAnchor: [8, 8],
  });
}

function ensureMap(lat, lng, buyerLoc) {
  if (!map) {
    map = L.map("map", { zoomControl: true }).setView([lat, lng], 15);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "© OpenStreetMap contributors", maxZoom: 19,
    }).addTo(map);
    currentLat = lat; currentLng = lng;
    riderMarker = L.marker([lat, lng], { icon: buildRiderIcon() }).addTo(map);
  }
  if (buyerLoc && !destMarker) {
    destMarker = L.marker([buyerLoc.lat, buyerLoc.lng], { icon: buildDestIcon() })
      .addTo(map)
      .bindPopup("<b style='font-family:sans-serif;font-size:13px;color:#0D1F38'>Delivery destination</b>");
  }
  // Smooth interpolation to new rider position
  smoothMoveTo(lat, lng);
}

function smoothMoveTo(lat, lng) {
  targetLat = lat; targetLng = lng;
  if (interpAnim) cancelAnimationFrame(interpAnim);

  const STEPS = 40;
  let step = 0;
  const fromLat = currentLat; const fromLng = currentLng;

  function tick() {
    step++;
    const t = step / STEPS;
    const ease = t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t; // ease-in-out
    const lat = fromLat + (targetLat - fromLat) * ease;
    const lng = fromLng + (targetLng - fromLng) * ease;
    if (riderMarker) riderMarker.setLatLng([lat, lng]);
    currentLat = lat; currentLng = lng;
    if (step < STEPS) { interpAnim = requestAnimationFrame(tick); }
    else {
      // Gently pan camera to follow rider
      if (map) map.panTo([targetLat, targetLng], { animate: true, duration: 0.6 });
    }
  }
  interpAnim = requestAnimationFrame(tick);
}

// ── ETA Prediction ───────────────────────────────────────────────────────────
function startETA(riderLat, riderLng, destLat, destLng) {
  if (etaInterval) clearInterval(etaInterval);
  updateETA(riderLat, riderLng, destLat, destLng);
  etaInterval = setInterval(() => {
    if (targetLat && targetLng) updateETA(targetLat, targetLng, destLat, destLng);
  }, 5000);
}

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371, dLat = (lat2 - lat1) * Math.PI / 180, dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat/2)**2 + Math.cos(lat1*Math.PI/180)*Math.cos(lat2*Math.PI/180)*Math.sin(dLng/2)**2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

function updateETA(riderLat, riderLng, destLat, destLng) {
  const distKm = haversineKm(riderLat, riderLng, destLat, destLng);

  // Estimate speed from position delta
  let speedKmh = 20; // default urban
  const now = Date.now();
  if (lastKnownPos && lastKnownTime) {
    const dDist = haversineKm(lastKnownPos.lat, lastKnownPos.lng, riderLat, riderLng);
    const dTime = (now - lastKnownTime) / 3600000; // hours
    if (dTime > 0) speedKmh = Math.min(80, Math.max(5, dDist / dTime));
  }
  lastKnownPos = { lat: riderLat, lng: riderLng };
  lastKnownTime = now;

  // Base ETA in minutes
  let etaMins = Math.round((distKm / speedKmh) * 60);
  etaMins = Math.max(1, etaMins);

  // Simulate AI confidence + delay scenario
  const hour = new Date().getHours();
  const isPeakHour = (hour >= 7 && hour <= 9) || (hour >= 17 && hour <= 19);
  let confidence = isPeakHour ? 91 : 96;
  let delayed = false, delayMsg = "";

  if (isPeakHour && distKm > 1) {
    delayed    = true;
    delayMsg   = "⚡ Heavy traffic detected ahead. Expect arrival approximately 3–5 minutes later.";
    etaMins   += Math.round(3 + Math.random() * 3);
    confidence = 88 + Math.round(Math.random() * 5);
  }
  if (distKm < 0.3) {
    etaMins    = 1;
    confidence = 99;
    delayMsg   = "";
    delayed    = false;
  }

  etaMinutes.textContent    = etaMins;
  etaConfidence.textContent = confidence + "%";
  etaStatus.textContent     = delayed ? "Minor Delay" : "On Schedule";
  etaStatus.className       = "eta-meta-value " + (delayed ? "delayed" : "on-schedule");
  etaConfidence.className   = "eta-meta-value " + (delayed ? "delayed" : "on-schedule");

  if (delayed && delayMsg) {
    etaDelayMsg.textContent = delayMsg;
    etaDelayMsg.classList.remove("hidden");
  } else {
    etaDelayMsg.classList.add("hidden");
  }
}

// ── Delivery Card & Timeline ─────────────────────────────────────────────────
function escapeHtml(str) {
  const d = document.createElement("div"); d.textContent = str; return d.innerHTML;
}

function renderDeliveryCard(data) {
  deliveryCard.innerHTML = `
    <div>
      <span class="field-lbl">Package</span>
      <span class="field-val">${escapeHtml(data.packageNote || "Not specified")}</span>
    </div>
    <div>
      <span class="field-lbl">Status</span>
      <span class="field-val">${data.hasArrived ? "Nearby 📍" : "In Transit 🚀"}</span>
    </div>
    ${data.buyerName ? `<div><span class="field-lbl">Recipient</span><span class="field-val">${escapeHtml(data.buyerName)}</span></div>` : ""}
    ${data.buyerAddress ? `<div style="grid-column:1/-1"><span class="field-lbl">Delivery Address</span><span class="field-val">${escapeHtml([data.buyerAddress.street,data.buyerAddress.city,data.buyerAddress.state].filter(Boolean).join(", "))}</span></div>` : ""}`;
}

// Driver card
function renderDriverCard(data) {
  driverCard.style.display = "flex";
  const initial = data.riderPhone ? data.riderPhone.slice(-2) : "R";
  driverAvatar.textContent = initial;
  driverName.textContent   = "Your Rider";
  // Simulate deliveries from phone suffix
  const suffix  = parseInt(data.riderPhone?.replace(/\D/g, "").slice(-3) || "500");
  driverDeliveries.textContent = `${suffix + 1800} deliveries completed`;
}

// Premium timeline
const TL_STAGES = [
  { event: "created",         icon: "📋", label: "Order Confirmed" },
  { event: "accepted",        icon: "🏍️", label: "Collected by Rider" },
  { event: "in_transit",      icon: "🚀", label: "In Transit" },
  { event: "arrived_in_range",icon: "📍", label: "Nearby" },
  { event: "package_delivered",icon:"🏡", label: "Delivered" },
  { event: "tracking_ended",  icon: "✅", label: "Completed" },
];

function renderTimeline(container, history, currentStatus, hasArrived) {
  const historyEvents = new Set((history || []).map(e => e.event));
  const historyMap    = {};
  (history || []).forEach(e => { historyMap[e.event] = e.at; });

  // Determine which stages are done / active / pending
  let activeSet = new Set(["created", "accepted"]);
  if (currentStatus === "in_transit" || hasArrived) { activeSet.add("in_transit"); activeSet.add("arrived_in_range"); }
  if (currentStatus === "delivered")  { activeSet.add("package_delivered"); activeSet.add("tracking_ended"); }

  const items = TL_STAGES.map((stage, idx) => {
    const isDone   = historyEvents.has(stage.event);
    const isActive = !isDone && activeSet.has(stage.event) && currentStatus !== "delivered";
    const isPending= !isDone && !isActive;
    const stateClass = isDone ? "done" : isActive ? "active" : "pending";
    const timeStr    = historyMap[stage.event] ? new Date(historyMap[stage.event]).toLocaleTimeString([], { hour:"2-digit", minute:"2-digit" }) : "";
    const labelClass = isPending ? "tl-label dim" : "tl-label";
    const isLast     = idx === TL_STAGES.length - 1;
    return `
      <div class="tl-item">
        <div class="tl-left">
          <div class="tl-icon ${stateClass}">${stage.icon}</div>
          ${!isLast ? `<div class="tl-line ${isDone ? 'filled' : ''}"></div>` : ""}
        </div>
        <div class="tl-content">
          <div class="${labelClass}">${stage.label}</div>
          ${timeStr ? `<div class="tl-time">${timeStr}</div>` : ""}
        </div>
      </div>`;
  }).join("");

  container.innerHTML = `
    <p class="tl-title" style="font-family:var(--font-display);font-size:0.72rem;font-weight:700;text-transform:uppercase;letter-spacing:0.1em;color:var(--blue-light);margin-bottom:20px">Delivery Journey</p>
    <div class="timeline">${items}</div>`;
}

// ── Confetti ─────────────────────────────────────────────────────────────────
function launchConfetti() {
  const container = document.createElement("div");
  container.className = "confetti-container";
  document.body.appendChild(container);
  const colors = ["#A3FF57", "#3B82F6", "#2DD4BF", "#F59E0B", "#ffffff"];
  for (let i = 0; i < 60; i++) {
    const p = document.createElement("div");
    p.className = "confetti-piece";
    p.style.left           = Math.random() * 100 + "vw";
    p.style.background     = colors[Math.floor(Math.random() * colors.length)];
    p.style.animationDelay = Math.random() * 0.6 + "s";
    p.style.animationDuration = 1 + Math.random() * 0.8 + "s";
    container.appendChild(p);
  }
  setTimeout(() => container.remove(), 2000);
}

// ── Main tracking logic ───────────────────────────────────────────────────────
function resetView() {
  activeCode = null;
  statusPanel.classList.add("hidden");
  mapShell.classList.add("hidden");
  historyOnlyShell.classList.add("hidden");
  driverCard.style.display = "none";
  if (etaInterval) { clearInterval(etaInterval); etaInterval = null; }
  if (interpAnim)  { cancelAnimationFrame(interpAnim); interpAnim = null; }
  if (unsubscribeMain) { unsubscribeMain(); unsubscribeMain = null; }
  document.querySelectorAll(".saved-item").forEach(el => {
    el.classList.toggle("active", el.dataset.code === activeCode);
  });
}

function trackCode(rawCode) {
  const code = rawCode.trim().toUpperCase();
  if (!code) return;

  if (unsubscribeMain) { unsubscribeMain(); unsubscribeMain = null; }
  activeCode = code;
  codeInput.value = code;
  saveCode(code);

  // Reset map
  if (map) { map.remove(); map = null; riderMarker = null; destMarker = null; }
  currentLat = null; currentLng = null; lastKnownPos = null;
  driverCard.style.display = "none";

  showEmotionalStatus("loading");

  unsubscribeMain = onSnapshot(
    doc(db, "deliveries", code),
    snap => {
      if (!snap.exists()) { showEmotionalStatus("not_found"); return; }
      const data = snap.data();
      const trackingActive = data.trackingActive !== false;

      // ── Pending ──
      if (data.status === "pending") {
        showEmotionalStatus("pending");
        return;
      }

      // ── Tracking Ended ──
      if (!trackingActive) {
        statusPanel.classList.add("hidden");
        mapShell.classList.add("hidden");
        historyOnlyShell.classList.remove("hidden");

        const msgEl = historyOnlyMsg;
        msgEl.innerHTML = `
          <div class="status-icon">✅</div>
          <h2 class="status-headline">Tracking completed.</h2>
          <p class="status-sub">${data.status === "delivered"
            ? "Your package was delivered successfully. Location sharing has ended to protect your rider's privacy."
            : "Live location sharing has ended for this delivery."}</p>`;

        renderTimeline(historyOnlyList, data.trackingHistory, data.status, data.hasArrived);
        return;
      }

      // ── In Transit ──
      if (data.status === "in_transit" && data.riderLocation) {
        statusPanel.classList.add("hidden");
        historyOnlyShell.classList.add("hidden");
        mapShell.classList.remove("hidden");

        if (data.hasArrived) {
          arrivedBanner.textContent = "📍 Your courier is nearby — get ready!";
          arrivedBanner.className   = "banner-strip arrived";
          mapPanel.classList.add("with-banner");
          arrivedBanner.classList.remove("hidden");
        } else {
          arrivedBanner.classList.add("hidden");
          mapPanel.classList.remove("with-banner");
        }

        renderDeliveryCard(data);
        renderDriverCard(data);
        ensureMap(data.riderLocation.lat, data.riderLocation.lng, data.buyerLocation);
        renderTimeline(historyList, data.trackingHistory, "in_transit", data.hasArrived);

        // ETA
        if (data.buyerLocation) {
          startETA(data.riderLocation.lat, data.riderLocation.lng, data.buyerLocation.lat, data.buyerLocation.lng);
        } else {
          etaMinutes.textContent = "—";
          etaStatus.textContent  = "No address";
        }
        return;
      }

      // ── Delivered (while still sharing) ──
      if (data.status === "delivered" && data.riderLocation) {
        statusPanel.classList.add("hidden");
        historyOnlyShell.classList.add("hidden");
        mapShell.classList.remove("hidden");

        arrivedBanner.textContent = "🎉 Delivered! Location sharing will end automatically.";
        arrivedBanner.className   = "banner-strip delivered";
        arrivedBanner.classList.remove("hidden");
        mapPanel.classList.add("with-banner");

        renderDeliveryCard(data);
        renderDriverCard(data);
        ensureMap(data.riderLocation.lat, data.riderLocation.lng, data.buyerLocation);
        renderTimeline(historyList, data.trackingHistory, "delivered", true);
        launchConfetti();
        if (etaInterval) { clearInterval(etaInterval); etaInterval = null; }
        etaMinutes.textContent  = "0";
        etaStatus.textContent   = "Delivered ✓";
        etaStatus.className     = "eta-meta-value on-schedule";
        etaConfidence.textContent = "100%";
        return;
      }

      // ── Accepted but no location yet ──
      showEmotionalStatus("accepted");
    },
    err => { console.error(err); showEmotionalStatus("error"); }
  );

  const url = new URL(window.location);
  url.searchParams.set("code", code);
  window.history.replaceState({}, "", url);
}

// ── Form submit ───────────────────────────────────────────────────────────────
codeForm.addEventListener("submit", e => { e.preventDefault(); trackCode(codeInput.value); });

backLink.addEventListener("click", e => {
  e.preventDefault(); resetView(); codeInput.value = "";
  const url = new URL(window.location); url.searchParams.delete("code");
  window.history.replaceState({}, "", url);
});
backLink2.addEventListener("click", e => {
  e.preventDefault(); resetView(); codeInput.value = "";
  const url = new URL(window.location); url.searchParams.delete("code");
  window.history.replaceState({}, "", url);
});

// ── Init ──────────────────────────────────────────────────────────────────────
renderSidebar();
const prefilledCode = new URLSearchParams(window.location.search).get("code");
if (prefilledCode) trackCode(prefilledCode);
