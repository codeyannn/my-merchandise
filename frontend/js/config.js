/**
 * config.js
 * Frontend configuration for PreOrderMerchApp.
 */

const CONFIG = {
  API_URL:
    window.localStorage.getItem("PO_API_URL") ||
    "https://script.google.com/macros/s/AKfycbz_ivOs_ijX7WOTlMSKRKYowjzYsGUn3fQGDbyDdN9WXbSwWP-6lsFnTfxEhsAZeN9E/exec",
  GOOGLE_CLIENT_ID:
    window.localStorage.getItem("PO_GOOGLE_CLIENT_ID") ||
    "1096268093067-ss5jjd4k237jhtdbl7glerqn4mbaf0i1.apps.googleusercontent.com",
  LOCAL_MOCK: window.localStorage.getItem("PO_LOCAL_MOCK") === "1",
  DEMO_MODE: false,
};
