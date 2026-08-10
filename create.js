// ==========================================================================
// GoTracka v2.0 — create.js
// Refactored seller delivery creation. Firebase calls preserved exactly.
// ==========================================================================

import { db, auth } from "./firebase-config.js";
import {
  doc, setDoc, serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import {
  RecaptchaVerifier, signInWithPhoneNumber,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

// ── DOM refs ─────────────────────────────────────────────────────────────────
const stepInfo      = document.getElementById("stepInfo");
const stepPhone     = document.getElementById("stepPhone");
const stepOtp       = document.getElementById("stepOtp");
const stepResult    = document.getElementById("stepResult");
const stepDots      = document.querySelectorAll(".step-dot");

const packageInput  = document.getElementById("packageInput");
const buyerInput    = document.getElementById("buyerInput");
const streetInput   = document.getElementById("streetInput");
const cityInput     = document.getElementById("cityInput");
const stateInput    = document.getElementById("stateInput");
const toPhoneBtn    = document.getElementById("toPhoneBtn");

const phoneInput    = document.getElementById("phoneInput");
const sendCodeBtn   = document.getElementById("sendCodeBtn");
const phoneError    = document.getElementById("phoneError");
const backToInfoBtn = document.getElementById("backToInfoBtn");

const phoneDisplay  = document.getElementById("phoneDisplay");
const otpInput      = document.getElementById("otpInput");
const verifyBtn     = document.getElementById("verifyBtn");
const otpError      = document.getElementById("otpError");
const backToPhoneBtn= document.getElementById("backToPhoneBtn");

const resultCode    = document.getElementById("resultCode");
const copyCodeBtn   = document.getElementById("copyCodeBtn");
const trackThisBtn  = document.getElementById("trackThisBtn");
const createAnotherBtn = document.getElementById("createAnotherBtn");

const steps = [stepInfo, stepPhone, stepOtp, stepResult];
let confirmationResult = null;
let recaptchaVerifier  = null;

// ── Step navigation ───────────────────────────────────────────────────────────
function goToStep(index) {
  steps.forEach((s, i) => s.classList.toggle("active", i === index));
  stepDots.forEach((dot, i) => {
    dot.classList.toggle("active", i === index);
    dot.classList.toggle("done", i < index);
  });
}

// State chips
document.querySelectorAll(".state-chip").forEach(chip => {
  chip.addEventListener("click", () => { stateInput.value = chip.textContent; });
});

toPhoneBtn.addEventListener("click", () => {
  goToStep(1);
  recaptchaVerifier = recaptchaVerifier || new RecaptchaVerifier(auth, "recaptcha-container", { size: "invisible" });
});
backToInfoBtn.addEventListener("click", () => goToStep(0));
backToPhoneBtn.addEventListener("click", () => { otpInput.value = ""; clearError(otpError); goToStep(1); });

// ── Helpers ───────────────────────────────────────────────────────────────────
function normalizeNigerianPhone(input) {
  const digits = input.replace(/\D/g, "");
  if (digits.startsWith("234")) return `+${digits}`;
  if (digits.startsWith("0"))   return `+234${digits.slice(1)}`;
  return `+234${digits}`;
}

function showError(el, msg) { el.textContent = msg; el.classList.add("visible"); }
function clearError(el)     { el.textContent = ""; el.classList.remove("visible"); }
function setLoading(btn, loading, label) { btn.disabled = loading; btn.textContent = loading ? "Please wait…" : label; }

// ── Step 2: Send OTP ──────────────────────────────────────────────────────────
sendCodeBtn.addEventListener("click", async () => {
  clearError(phoneError);
  if (!phoneInput.value.trim()) { showError(phoneError, "Please enter your phone number."); return; }
  const phone = normalizeNigerianPhone(phoneInput.value);
  setLoading(sendCodeBtn, true, "Send Verification Code");
  try {
    confirmationResult = await signInWithPhoneNumber(auth, phone, recaptchaVerifier);
    phoneDisplay.textContent = phone;
    goToStep(2);
    otpInput.focus();
  } catch (err) {
    console.error(err);
    showError(phoneError, "Could not send code: " + err.message);
  } finally {
    setLoading(sendCodeBtn, false, "Send Verification Code");
  }
});

// ── Geocode address ───────────────────────────────────────────────────────────
async function geocodeAddress({ street, city, state }) {
  const query = [street, city, state, "Nigeria"].filter(Boolean).join(", ");
  if (!query.trim()) return null;
  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(query)}`,
      { headers: { "Accept-Language": "en" } }
    );
    const results = await res.json();
    if (!results?.length) return null;
    return { lat: parseFloat(results[0].lat), lng: parseFloat(results[0].lon) };
  } catch (err) { console.error("Geocoding failed:", err); return null; }
}

// ── Generate code — same charset as original ──────────────────────────────────
const CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function generateDeliveryCode(length = 6) {
  let code = "";
  for (let i = 0; i < length; i++) code += CHARS[Math.floor(Math.random() * CHARS.length)];
  return code;
}

// ── Step 3: Verify OTP + Create Delivery ─────────────────────────────────────
verifyBtn.addEventListener("click", async () => {
  clearError(otpError);
  if (otpInput.value.trim().length < 6) {
    showError(otpError, "Enter the 6-digit code sent to your phone."); return;
  }
  setLoading(verifyBtn, true, "Verify & Create Delivery");

  try {
    const credential = await confirmationResult.confirm(otpInput.value.trim());
    const user = credential.user;

    const street     = streetInput.value.trim();
    const city       = cityInput.value.trim();
    const state      = stateInput.value.trim();
    const hasAddress = street || city || state;

    let buyerLocation = null;
    if (hasAddress) {
      verifyBtn.textContent = "Locating address…";
      buyerLocation = await geocodeAddress({ street, city, state });
    }

    verifyBtn.textContent = "Creating delivery…";
    const code = generateDeliveryCode();

    // ── Firebase write — SAME schema as v1 ──
    await setDoc(doc(db, "deliveries", code), {
      code,
      packageNote:     packageInput.value.trim() || "No description",
      buyerName:       buyerInput.value.trim()   || "Not specified",
      buyerAddress:    hasAddress ? { street, city, state } : null,
      buyerLocation,
      status:          "pending",
      sellerId:        user.uid,
      sellerPhone:     user.phoneNumber,
      riderId:         null,
      riderPhone:      null,
      riderLocation:   null,
      trackingActive:  false,
      hasArrived:      false,
      trackingHistory: [{ event: "created", at: Date.now() }],
      createdAt:       serverTimestamp(),
    });

    resultCode.textContent = code;
    trackThisBtn.href      = `track.html?code=${code}`;
    goToStep(3);

    if (hasAddress && !buyerLocation) {
      setTimeout(() => alert(
        "Delivery created! Address saved, but we couldn't pinpoint it precisely — geofencing won't be available for this delivery; it'll use a timer instead."
      ), 300);
    }
  } catch (err) {
    console.error(err);
    showError(otpError, "That code didn't match, or something went wrong. Please try again.");
  } finally {
    setLoading(verifyBtn, false, "Verify & Create Delivery");
  }
});

// ── Step 4: result actions ────────────────────────────────────────────────────
copyCodeBtn.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(resultCode.textContent);
    copyCodeBtn.textContent = "Copied ✓";
    setTimeout(() => (copyCodeBtn.textContent = "Copy Code"), 1800);
  } catch { /* code already visible on screen */ }
});

createAnotherBtn.addEventListener("click", () => {
  [packageInput, buyerInput, streetInput, cityInput, stateInput, phoneInput, otpInput]
    .forEach(el => (el.value = ""));
  clearError(phoneError);
  clearError(otpError);
  goToStep(0);
});
