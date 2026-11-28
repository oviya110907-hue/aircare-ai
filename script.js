/**
 * ============================================================================
 * AirCare AI — Urban Air Quality Assistant (Security & Efficiency Hardened)
 * Powered by Open-Meteo Geocoding & Air Quality APIs (No API Key Required)
 * ============================================================================
 */

"use strict";

/* --------------------------------------------------------------------------
   1. Configuration & Constants
   -------------------------------------------------------------------------- */
const GEOCODING_API_URL = "https://geocoding-api.open-meteo.com/v1/search";
const AIR_QUALITY_API_URL = "https://air-quality-api.open-meteo.com/v1/air-quality";
const DEFAULT_CITY = "London";

const CACHE_TTL_MS = 5 * 60 * 1000; // 5-minute sessionStorage cache lifetime
const SUBMIT_COOLDOWN_MS = 300; // 300ms submit cooldown to block accidental double-requests
const INPUT_DEBOUNCE_MS = 300; // 300ms autocomplete typing debounce

// Allows Unicode letters, spaces, hyphens, commas, and periods (2-60 chars)
const VALID_CITY_REGEX = /^[\p{L}\s\-,.]+$/u;
const HAS_LETTER_REGEX = /\p{L}/u;

/**
 * Guideline reference thresholds (ug/m3) used to evaluate individual pollutants
 * and calculate relative risk bars. Based on WHO / urban air quality benchmarks.
 */
const POLLUTANT_META = {
  pm2_5: {
    label: "PM2.5",
    elevatedLimit: 35,
    maxBar: 100
  },
  pm10: {
    label: "PM10",
    elevatedLimit: 75,
    maxBar: 200
  },
  carbon_monoxide: {
    label: "CO",
    elevatedLimit: 4000,
    maxBar: 10000
  },
  nitrogen_dioxide: {
    label: "NO₂",
    elevatedLimit: 100,
    maxBar: 250
  },
  ozone: {
    label: "O₃",
    elevatedLimit: 120,
    maxBar: 240
  }
};

/**
 * Application State — keeps track of latest API response, user profile,
 * active forecast chart metric, AbortControllers, and hover chart states.
 */
const appState = {
  location: null,
  airData: null,
  forecast24h: [],
  activeProfile: "general",
  activeChartMetric: "us_aqi",
  autocompleteController: null,
  activeRequestController: null,
  requestSequence: 0,
  lastSubmitTime: 0,
  forecastHoverIndex: -1,
  forecastGeometry: null,
  pollutantHoverIndex: -1,
  pollutantGeometry: null
};

/* --------------------------------------------------------------------------
   2. DOM Element References
   -------------------------------------------------------------------------- */
const elements = {
  searchForm: document.getElementById("city-search-form"),
  cityInput: document.getElementById("city-input"),
  suggestionsList: document.getElementById("search-suggestions"),
  locateBtn: document.getElementById("locate-btn"),
  themeToggle: document.getElementById("theme-toggle"),
  themeIconSun: document.getElementById("theme-icon-sun"),
  themeIconMoon: document.getElementById("theme-icon-moon"),
  quickCityBtns: document.querySelectorAll(".quick-city-btn"),

  statusBanner: document.getElementById("status-banner"),
  statusSpinner: document.getElementById("status-spinner"),
  statusMessage: document.getElementById("status-message"),

  locationName: document.getElementById("location-name"),
  locationMeta: document.getElementById("location-meta"),
  lastUpdated: document.getElementById("last-updated"),

  aqiGaugeProgress: document.getElementById("aqi-gauge-progress"),
  aqiValue: document.getElementById("aqi-value"),
  aqiCategoryBadge: document.getElementById("aqi-category-badge"),
  aqiHeadline: document.getElementById("aqi-headline"),
  aqiDescription: document.getElementById("aqi-description"),
  dominantPollutant: document.getElementById("dominant-pollutant"),
  bestWindowTip: document.getElementById("best-window-tip"),
  aqiScalePointer: document.getElementById("aqi-scale-pointer"),

  profilePills: document.querySelectorAll(".profile-pill"),
  aiSummaryText: document.getElementById("ai-summary-text"),
  adviceOutdoor: document.getElementById("advice-outdoor"),
  adviceExercise: document.getElementById("advice-exercise"),
  adviceMask: document.getElementById("advice-mask"),
  badgeOutdoor: document.getElementById("badge-outdoor"),
  badgeExercise: document.getElementById("badge-exercise"),
  badgeMask: document.getElementById("badge-mask"),

  metricTabs: document.querySelectorAll(".metric-tab"),
  forecastPanel: document.getElementById("forecast-panel"),
  forecastCanvas: document.getElementById("forecast-chart"),
  forecastSrCaption: document.getElementById("forecast-sr-caption"),
  forecastSrMetricCol: document.getElementById("forecast-sr-metric-col"),
  forecastSrTbody: document.getElementById("forecast-sr-tbody"),
  pollutantCanvas: document.getElementById("pollutant-chart"),
  chartFallbackMessage: document.getElementById("chart-fallback-message"),
  hourlyStrip: document.getElementById("hourly-strip")
};

/* --------------------------------------------------------------------------
   3. Initialization & Event Listeners
   -------------------------------------------------------------------------- */
document.addEventListener("DOMContentLoaded", () => {
  initTheme();

  // Only bind full dashboard interactions when running on index.html (not test.html)
  if (!elements.searchForm || !elements.forecastCanvas) {
    return;
  }

  bindEventListeners();
  bindChartInteractions();

  // Initialize scale pointer position via CSSOM (safe under strict CSP)
  elements.aqiScalePointer.style.left = "0%";

  // Load saved city if available, otherwise load default urban benchmark city
  const savedLocation = loadSavedLocation();
  if (savedLocation) {
    loadAirQualityForLocation(savedLocation);
  } else {
    searchAndLoadFirstMatch(DEFAULT_CITY);
  }
});

function bindEventListeners() {
  // Handle city search form submission with 300ms cooldown + strict input validation
  elements.searchForm.addEventListener("submit", (event) => {
    event.preventDefault();
    hideSuggestions();

    const now = Date.now();
    if (now - appState.lastSubmitTime < SUBMIT_COOLDOWN_MS) {
      return;
    }
    appState.lastSubmitTime = now;

    const validation = validateCityQuery(elements.cityInput.value);
    if (!validation.valid) {
      showStatus(validation.error, "error");
      return;
    }

    elements.cityInput.value = validation.value;
    searchAndLoadFirstMatch(validation.value);
  });

  // Live autocomplete suggestions as the user types (300ms debounce)
  let debounceTimer = null;
  elements.cityInput.addEventListener("input", () => {
    clearTimeout(debounceTimer);
    const validation = validateCityQuery(elements.cityInput.value);

    if (!validation.valid) {
      abortAutocomplete();
      hideSuggestions();
      return;
    }

    debounceTimer = setTimeout(() => {
      fetchCitySuggestions(validation.value);
    }, INPUT_DEBOUNCE_MS);
  });

  // Close suggestions dropdown on outside click or Escape key
  document.addEventListener("click", (event) => {
    if (!event.target.closest(".search-wrapper")) {
      hideSuggestions();
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      hideSuggestions();
    }
  });

  // Quick-select preset cities (cancels in-flight requests + validates)
  elements.quickCityBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const validation = validateCityQuery(btn.dataset.city || "");
      if (!validation.valid) return;

      elements.cityInput.value = validation.value;
      hideSuggestions();
      searchAndLoadFirstMatch(validation.value);
    });
  });

  // Browser GPS Geolocation button
  elements.locateBtn.addEventListener("click", handleGeolocation);

  // Light / Dark theme toggle
  elements.themeToggle.addEventListener("click", toggleTheme);

  // Personalized Health Profile selector
  elements.profilePills.forEach((pill) => {
    pill.addEventListener("click", () => {
      elements.profilePills.forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
      appState.activeProfile = pill.dataset.profile;
      renderHealthRecommendations();
    });
  });

  // 24-Hour Forecast Chart metric switcher (US AQI, PM2.5, PM10, O3) with ARIA tablist support
  const tabsArray = Array.from(elements.metricTabs);
  tabsArray.forEach((tab, index) => {
    tab.addEventListener("click", () => {
      activateMetricTab(tab);
    });

    tab.addEventListener("keydown", (event) => {
      let targetIndex = -1;
      if (event.key === "ArrowRight") {
        targetIndex = (index + 1) % tabsArray.length;
      } else if (event.key === "ArrowLeft") {
        targetIndex = (index - 1 + tabsArray.length) % tabsArray.length;
      } else if (event.key === "Home") {
        targetIndex = 0;
      } else if (event.key === "End") {
        targetIndex = tabsArray.length - 1;
      }

      if (targetIndex >= 0) {
        event.preventDefault();
        tabsArray[targetIndex].focus();
        activateMetricTab(tabsArray[targetIndex]);
      }
    });
  });

  // Re-render responsive Canvas charts when viewport resizes
  let resizeTimer = null;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (appState.airData) {
        renderForecastChart();
        renderPollutantComparisonChart();
      }
    }, 120);
  });
}

/* --------------------------------------------------------------------------
   4. Input Sanitization & Validation
   -------------------------------------------------------------------------- */

/**
 * Sanitizes and validates city search input:
 * - Trims whitespace and collapses repeated spaces
 * - Enforces 2–60 character length
 * - Allows only letters, spaces, hyphens, commas, and periods
 */
function validateCityQuery(rawInput) {
  const normalized = String(rawInput ?? "")
    .trim()
    .replace(/\s+/g, " ");

  if (!normalized) {
    return {
      valid: false,
      value: "",
      error: "Please enter a city or location name to search."
    };
  }

  if (normalized.length < 2 || normalized.length > 60) {
    return {
      valid: false,
      value: normalized,
      error: "City name must be between 2 and 60 characters long."
    };
  }

  if (!VALID_CITY_REGEX.test(normalized) || !HAS_LETTER_REGEX.test(normalized)) {
    return {
      valid: false,
      value: normalized,
      error: "Invalid characters detected. Use only letters, spaces, hyphens, commas, or periods."
    };
  }

  return { valid: true, value: normalized, error: "" };
}

/* --------------------------------------------------------------------------
   5. SessionStorage Caching (5-Minute TTL Keyed by Rounded Coordinates)
   -------------------------------------------------------------------------- */

function buildAirQualityCacheKey(lat, lon) {
  const roundedLat = Number(lat).toFixed(2);
  const roundedLon = Number(lon).toFixed(2);
  return `aircare_aqi_${roundedLat}_${roundedLon}`;
}

function buildGeocodeCacheKey(query) {
  return `aircare_geo_${query.toLowerCase()}`;
}

function readSessionCache(key) {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;

    const entry = JSON.parse(raw);
    if (!entry || typeof entry.timestamp !== "number" || !entry.data) {
      sessionStorage.removeItem(key);
      return null;
    }

    if (Date.now() - entry.timestamp >= CACHE_TTL_MS) {
      sessionStorage.removeItem(key);
      return null;
    }

    return entry.data;
  } catch {
    return null;
  }
}

function writeSessionCache(key, data) {
  try {
    sessionStorage.setItem(
      key,
      JSON.stringify({
        timestamp: Date.now(),
        data
      })
    );
  } catch {
    // Ignore storage quota or private-mode sessionStorage errors cleanly
  }
}

/* --------------------------------------------------------------------------
   6. Open-Meteo API Calls with AbortController Cancellation
   -------------------------------------------------------------------------- */

function abortAutocomplete() {
  if (appState.autocompleteController) {
    appState.autocompleteController.abort();
    appState.autocompleteController = null;
  }
}

function startNewActiveRequest() {
  if (appState.activeRequestController) {
    appState.activeRequestController.abort();
  }
  appState.activeRequestController = new AbortController();
  appState.requestSequence += 1;
  return {
    signal: appState.activeRequestController.signal,
    requestId: appState.requestSequence
  };
}

/**
 * Fetches matching cities from Open-Meteo Geocoding API for autocomplete.
 */
async function fetchCitySuggestions(query) {
  abortAutocomplete();
  appState.autocompleteController = new AbortController();

  try {
    const locations = await geocodeCity(query, 5, appState.autocompleteController.signal);
    renderSuggestions(locations);
  } catch (err) {
    if (err.name !== "AbortError") {
      hideSuggestions();
    }
  }
}

/**
 * Searches for a city and loads its live (or 5-min cached) air quality data.
 */
async function searchAndLoadFirstMatch(query) {
  const { signal, requestId } = startNewActiveRequest();
  const geoCacheKey = buildGeocodeCacheKey(query);
  const cachedLocations = readSessionCache(geoCacheKey);

  if (cachedLocations && cachedLocations.length) {
    await loadAirQualityForLocation(cachedLocations[0], { signal, requestId });
    return;
  }

  showStatus(`Searching for "${query}"...`, "info", true);
  try {
    const locations = await geocodeCity(query, 1, signal);
    if (requestId !== appState.requestSequence) return;

    if (!locations.length) {
      showStatus(`No location found matching "${query}". Try a nearby major city.`, "error");
      return;
    }

    writeSessionCache(geoCacheKey, locations);
    await loadAirQualityForLocation(locations[0], { signal, requestId });
  } catch (err) {
    if (err.name === "AbortError" || requestId !== appState.requestSequence) return;
    showStatus(err.message || "Unable to search for that location right now.", "error");
  }
}

/**
 * Queries Open-Meteo Geocoding API safely using URLSearchParams.
 */
async function geocodeCity(query, count = 5, signal = undefined) {
  const params = new URLSearchParams({
    name: query,
    count: String(count),
    language: "en",
    format: "json"
  });

  const response = await fetch(`${GEOCODING_API_URL}?${params.toString()}`, { signal });

  if (!response.ok) {
    throw new Error(`Location lookup failed (HTTP ${response.status}).`);
  }

  const data = await response.json();
  return Array.isArray(data.results) ? data.results : [];
}

/**
 * Loads live current + 48h hourly air quality data for coordinates,
 * checking the 5-minute rounded-coordinate sessionStorage cache first.
 */
async function loadAirQualityForLocation(location, activeCtx = null) {
  const ctx = activeCtx || startNewActiveRequest();
  const { signal, requestId } = ctx;

  const cacheKey = buildAirQualityCacheKey(location.latitude, location.longitude);
  const cachedData = readSessionCache(cacheKey);

  if (cachedData && cachedData.current && cachedData.hourly) {
    if (requestId !== appState.requestSequence) return;
    applyAirQualityData(location, cachedData);
    return;
  }

  showStatus(`Loading live air quality for ${location.name}...`, "info", true);

  const params = new URLSearchParams({
    latitude: String(location.latitude),
    longitude: String(location.longitude),
    current: "us_aqi,pm2_5,pm10,carbon_monoxide,nitrogen_dioxide,ozone",
    hourly: "us_aqi,pm2_5,pm10,carbon_monoxide,nitrogen_dioxide,ozone",
    timezone: "auto",
    forecast_days: "2"
  });

  try {
    const response = await fetch(`${AIR_QUALITY_API_URL}?${params.toString()}`, { signal });
    if (requestId !== appState.requestSequence) return;

    if (!response.ok) {
      throw new Error(`Open-Meteo Air Quality API error (HTTP ${response.status}).`);
    }

    const data = await response.json();
    if (requestId !== appState.requestSequence) return;

    if (!data || !data.current || !data.hourly) {
      throw new Error("Air quality data is unavailable for these coordinates.");
    }

    writeSessionCache(cacheKey, data);
    applyAirQualityData(location, data);
  } catch (err) {
    if (err.name === "AbortError" || requestId !== appState.requestSequence) return;
    showStatus(
      err.message || "Network error while fetching air quality data. Check your internet connection.",
      "error"
    );
  }
}

function applyAirQualityData(location, data) {
  appState.location = location;
  appState.airData = data;
  appState.forecast24h = extractNext24Hours(data.hourly, data.current.time);
  appState.forecastHoverIndex = -1;
  appState.pollutantHoverIndex = -1;

  saveLocation(location);
  highlightActiveQuickCity(location.name);
  renderDashboard();
  hideStatus();
}

/**
 * Uses the browser's Geolocation API to fetch air quality at the user's GPS position.
 */
function handleGeolocation() {
  if (!("geolocation" in navigator)) {
    showStatus("Geolocation is not supported by your browser. Please search by city name.", "error");
    return;
  }

  showStatus("Requesting your current location...", "info", true);
  navigator.geolocation.getCurrentPosition(
    (position) => {
      const { latitude, longitude } = position.coords;
      loadAirQualityForLocation({
        name: "Your Current Location",
        country: "GPS Coordinates",
        admin1: "",
        latitude: Number(latitude.toFixed(4)),
        longitude: Number(longitude.toFixed(4))
      });
    },
    (geoError) => {
      const reasons = {
        1: "Location permission was denied. Please search for your city above.",
        2: "Your location could not be determined right now.",
        3: "Location request timed out. Please try again or search by city."
      };
      showStatus(reasons[geoError.code] || "Unable to access your location.", "error");
    },
    { timeout: 10000 }
  );
}

/* --------------------------------------------------------------------------
   7. Data Processing Helpers
   -------------------------------------------------------------------------- */

/**
 * Maps a US AQI numeric value into one of the four required categories:
 * Good (0-50), Moderate (51-100), Poor (101-200), Hazardous (201+).
 */
function getAqiCategory(aqi) {
  if (aqi === null || aqi === undefined || Number.isNaN(Number(aqi))) {
    return {
      key: "unknown",
      label: "Unavailable",
      color: "#64748b",
      bg: "rgba(100, 116, 139, 0.14)",
      headline: "Live AQI score unavailable",
      description: "Open-Meteo did not report an AQI index for this hour."
    };
  }

  if (aqi <= 50) {
    return {
      key: "good",
      label: "Good",
      color: "#10b981",
      bg: "rgba(16, 185, 129, 0.14)",
      headline: "Clean & refreshing urban air",
      description: "Air pollution poses little or no risk. Ideal conditions for outdoor life."
    };
  }

  if (aqi <= 100) {
    return {
      key: "moderate",
      label: "Moderate",
      color: "#f59e0b",
      bg: "rgba(245, 158, 11, 0.14)",
      headline: "Acceptable air with mild urban haze",
      description: "Generally okay for most people, though unusually sensitive groups may feel mild irritation."
    };
  }

  if (aqi <= 200) {
    return {
      key: "poor",
      label: "Poor",
      color: "#f97316",
      bg: "rgba(249, 115, 22, 0.16)",
      headline: "Unhealthy pollution levels detected",
      description: "Elevated pollutants can affect breathing and cardiovascular comfort. Reduce prolonged outdoor exertion."
    };
  }

  return {
    key: "hazardous",
    label: "Hazardous",
    color: "#ef4444",
    bg: "rgba(239, 68, 68, 0.18)",
    headline: "Severe air pollution health alert",
    description: "Emergency-level pollution. Everyone should avoid outdoor exposure and keep indoor air filtered."
  };
}

/**
 * Finds the next 24 hours of forecast data starting from the current local hour.
 */
function extractNext24Hours(hourly, currentTimeStr) {
  const times = hourly.time || [];
  if (!times.length) return [];

  const hourPrefix = typeof currentTimeStr === "string" ? currentTimeStr.slice(0, 13) : "";
  let startIndex = times.findIndex((t) => t.startsWith(hourPrefix));
  if (startIndex === -1) startIndex = 0;

  const endIndex = Math.min(startIndex + 24, times.length);
  const slice = [];

  for (let i = startIndex; i < endIndex; i++) {
    slice.push({
      time: times[i],
      us_aqi: hourly.us_aqi ? hourly.us_aqi[i] : null,
      pm2_5: hourly.pm2_5 ? hourly.pm2_5[i] : null,
      pm10: hourly.pm10 ? hourly.pm10[i] : null,
      carbon_monoxide: hourly.carbon_monoxide ? hourly.carbon_monoxide[i] : null,
      nitrogen_dioxide: hourly.nitrogen_dioxide ? hourly.nitrogen_dioxide[i] : null,
      ozone: hourly.ozone ? hourly.ozone[i] : null
    });
  }

  return slice;
}

function findDominantPollutant(current) {
  let highestRatio = -1;
  let dominantName = "PM2.5";

  Object.entries(POLLUTANT_META).forEach(([key, meta]) => {
    const val = current[key];
    if (typeof val === "number") {
      const ratio = val / meta.elevatedLimit;
      if (ratio > highestRatio) {
        highestRatio = ratio;
        dominantName = meta.label;
      }
    }
  });

  return highestRatio >= 0 ? dominantName : "N/A";
}

function evaluatePollutantLevel(value, elevatedLimit) {
  if (value === null || value === undefined) {
    return { text: "N/A", badgeClass: "status-caution", color: "#64748b" };
  }
  const ratio = value / elevatedLimit;
  if (ratio <= 0.45) {
    return { text: "Low", badgeClass: "status-safe", color: "#10b981" };
  }
  if (ratio <= 0.9) {
    return { text: "Moderate", badgeClass: "status-caution", color: "#f59e0b" };
  }
  if (ratio <= 1.5) {
    return { text: "Elevated", badgeClass: "status-limit", color: "#f97316" };
  }
  return { text: "High", badgeClass: "status-danger", color: "#ef4444" };
}

/* --------------------------------------------------------------------------
   8. Dashboard Rendering Functions (Strictly textContent & DOM Creation)
   -------------------------------------------------------------------------- */

function renderDashboard() {
  renderHeroCard();
  renderPollutants();
  renderHealthRecommendations();
  renderHourlyTimeline();
  renderForecastChart();
  renderPollutantComparisonChart();
}

function renderHeroCard() {
  const { location, airData, forecast24h } = appState;
  const current = airData.current;
  const aqi = current.us_aqi;
  const category = getAqiCategory(aqi);

  document.documentElement.style.setProperty("--aqi-color", category.color);
  document.documentElement.style.setProperty("--aqi-bg", category.bg);

  elements.locationName.textContent = location.name;
  const regionParts = [location.admin1, location.country].filter(Boolean).join(", ");
  const coords = `${Number(location.latitude).toFixed(2)}°, ${Number(location.longitude).toFixed(2)}°`;
  const tz = airData.timezone ? ` • ${airData.timezone}` : "";
  elements.locationMeta.textContent = `${regionParts ? regionParts + " • " : ""}${coords}${tz}`;
  elements.lastUpdated.textContent = `Local time: ${formatDisplayTime(current.time)}`;

  const circumference = 477.52;
  const clampedAqi = typeof aqi === "number" ? Math.min(Math.max(aqi, 0), 350) : 0;
  const progressRatio = clampedAqi / 350;
  elements.aqiGaugeProgress.style.strokeDashoffset = String(circumference * (1 - progressRatio));

  elements.aqiValue.textContent = typeof aqi === "number" ? Math.round(aqi) : "N/A";
  elements.aqiCategoryBadge.textContent = category.label;
  elements.aqiHeadline.textContent = category.headline;
  elements.aqiDescription.textContent = category.description;

  elements.aqiScalePointer.style.left = `${computeScalePointerPercent(aqi)}%`;
  elements.dominantPollutant.textContent = findDominantPollutant(current);
  elements.bestWindowTip.textContent = computeCleanestWindow(forecast24h);
}

function computeScalePointerPercent(aqi) {
  if (typeof aqi !== "number") return 0;
  if (aqi <= 50) return (aqi / 50) * 16.67;
  if (aqi <= 100) return 16.67 + ((aqi - 50) / 50) * 16.67;
  if (aqi <= 200) return 33.33 + ((aqi - 100) / 100) * 33.33;
  return Math.min(66.67 + ((aqi - 200) / 150) * 33.33, 98);
}

function computeCleanestWindow(forecast) {
  const validHours = forecast.filter((h) => typeof h.us_aqi === "number");
  if (!validHours.length) return "Unavailable";

  let best = validHours[0];
  validHours.forEach((entry) => {
    if (entry.us_aqi < best.us_aqi) best = entry;
  });

  return `${formatHourLabel(best.time)} (AQI ${Math.round(best.us_aqi)})`;
}

function renderPollutants() {
  const { current, current_units: units = {} } = appState.airData;

  Object.entries(POLLUTANT_META).forEach(([key, meta]) => {
    const val = current[key];
    const unit = units[key] || "µg/m³";
    const status = evaluatePollutantLevel(val, meta.elevatedLimit);

    const valEl = document.getElementById(`val-${key}`);
    const unitEl = document.getElementById(`unit-${key}`);
    const tagEl = document.getElementById(`tag-${key}`);
    const barEl = document.getElementById(`bar-${key}`);

    valEl.textContent = typeof val === "number" ? formatPollutantValue(val) : "N/A";
    unitEl.textContent = unit;

    tagEl.textContent = status.text;
    tagEl.className = `pollutant-tag ${status.badgeClass}`;

    const barPercent = typeof val === "number" ? Math.min(Math.max((val / meta.maxBar) * 100, 5), 100) : 0;
    barEl.style.width = `${barPercent}%`;
    barEl.style.backgroundColor = status.color;
  });
}

function renderHealthRecommendations() {
  if (!appState.airData) return;

  const current = appState.airData.current;
  const aqi = current.us_aqi;
  const category = getAqiCategory(aqi);
  const profile = appState.activeProfile;
  const dominant = findDominantPollutant(current);

  const guidanceMap = {
    good: {
      summary: {
        general: `Air quality is Good (${aqi} AQI). Enjoy outdoor time and natural ventilation.`,
        sensitive: `Air quality is Good (${aqi} AQI). Breathing conditions are comfortable—keep rescue inhalers handy as routine.`,
        children: `Air quality is Good (${aqi} AQI). Great conditions for playgrounds, walks, and outdoor family time.`,
        athlete: `Air quality is Good (${aqi} AQI). Optimal conditions for high-intensity outdoor training.`
      },
      outdoor: { badge: "Safe", cls: "status-safe", text: "Ideal for walks, commuting, picnics, and opening windows for fresh air." },
      exercise: { badge: "Go Ahead", cls: "status-safe", text: "Full-intensity outdoor cardio, cycling, or running is completely safe." },
      mask: { badge: "Not Needed", cls: "status-safe", text: "No mask required outdoors for healthy air quality." }
    },
    moderate: {
      summary: {
        general: `Air quality is Moderate (${aqi} AQI, led by ${dominant}). Most people can continue normal routines.`,
        sensitive: `Air quality is Moderate (${aqi} AQI). Sensitive airways may notice ${dominant}—prefer shorter outdoor sessions.`,
        children: `Air quality is Moderate (${aqi} AQI). Keep an eye out for coughing or fatigue during active outdoor play.`,
        athlete: `Air quality is Moderate (${aqi} AQI). Consider pacing heavy endurance efforts away from busy roads.`
      },
      outdoor: { badge: "Mostly Safe", cls: "status-caution", text: "Normal outdoor errands are fine; sensitive groups should avoid lingering near heavy traffic." },
      exercise: { badge: "Moderate", cls: "status-caution", text: profile === "sensitive" ? "Choose brisk walks or indoor workouts over strenuous sprints." : "Outdoor exercise is acceptable; take breaks if you feel throat irritation." },
      mask: { badge: "Optional", cls: "status-caution", text: profile === "sensitive" ? "Consider a light KN95/KF94 mask in dense traffic corridors." : "Generally not needed unless commuting along congested roads." }
    },
    poor: {
      summary: {
        general: `Air quality is Poor (${aqi} AQI, primary pollutant ${dominant}). Limit prolonged outdoor exposure today.`,
        sensitive: `Alert: Poor air (${aqi} AQI). People with asthma or allergies should stay indoors and run air filtration.`,
        children: `Alert: Poor air (${aqi} AQI). Move children's play and senior walks indoors until AQI drops.`,
        athlete: `Alert: Poor air (${aqi} AQI). Deep breathing pulls ${dominant} deeper into lungs—shift training indoors.`
      },
      outdoor: { badge: "Limit Time", cls: "status-limit", text: "Keep outdoor trips brief, close street-facing windows, and avoid rush-hour roadways." },
      exercise: { badge: "Go Indoors", cls: "status-limit", text: "Swap outdoor runs for indoor gym, yoga, or low-intensity stretching." },
      mask: { badge: "Recommended", cls: "status-limit", text: "Wear a snug N95, KN95, or FFP2 mask when spending more than 15 minutes outside." }
    },
    hazardous: {
      summary: {
        general: `Health Alert: Hazardous air (${aqi} AQI, led by ${dominant}). Stay indoors with windows sealed.`,
        sensitive: `Critical Alert: Hazardous air (${aqi} AQI). Avoid going outside; use HEPA air purifiers and monitor symptoms closely.`,
        children: `Critical Alert: Hazardous air (${aqi} AQI). Keep children and older adults indoors in filtered air.`,
        athlete: `Critical Alert: Hazardous air (${aqi} AQI). Cancel all outdoor workouts immediately.`
      },
      outdoor: { badge: "Avoid", cls: "status-danger", text: "Avoid non-essential outdoor activity. Seal gaps around windows and run indoor HEPA filtration." },
      exercise: { badge: "Indoor Only", cls: "status-danger", text: "Avoid strenuous exertion even indoors if indoor air is unfiltered; stick to light mobility." },
      mask: { badge: "Required", cls: "status-danger", text: "Wear a well-fitted N95/FFP2 respirator for any unavoidable outdoor trip (cloth masks do not filter PM2.5)." }
    },
    unknown: {
      summary: {
        general: "Live AQI index is currently unavailable for this coordinate.",
        sensitive: "Live AQI index is currently unavailable; check individual pollutant cards below.",
        children: "Live AQI index is currently unavailable; check individual pollutant cards below.",
        athlete: "Live AQI index is currently unavailable; check individual pollutant cards below."
      },
      outdoor: { badge: "Check Data", cls: "status-caution", text: "Inspect PM2.5 and O₃ readings below before planning outdoor activities." },
      exercise: { badge: "Check Data", cls: "status-caution", text: "Verify local conditions before high-intensity workouts." },
      mask: { badge: "As Needed", cls: "status-caution", text: "Use a particulate mask if visible haze or smoke is present." }
    }
  };

  const plan = guidanceMap[category.key];
  elements.aiSummaryText.textContent = plan.summary[profile] || plan.summary.general;

  elements.adviceOutdoor.textContent = plan.outdoor.text;
  elements.badgeOutdoor.textContent = plan.outdoor.badge;
  elements.badgeOutdoor.className = `advice-status ${plan.outdoor.cls}`;

  elements.adviceExercise.textContent = plan.exercise.text;
  elements.badgeExercise.textContent = plan.exercise.badge;
  elements.badgeExercise.className = `advice-status ${plan.exercise.cls}`;

  elements.adviceMask.textContent = plan.mask.text;
  elements.badgeMask.textContent = plan.mask.badge;
  elements.badgeMask.className = `advice-status ${plan.mask.cls}`;
}

function renderHourlyTimeline() {
  elements.hourlyStrip.replaceChildren();
  const fragment = document.createDocumentFragment();

  appState.forecast24h.forEach((hour, index) => {
    const cat = getAqiCategory(hour.us_aqi);
    const card = document.createElement("div");
    card.className = `hour-card${index === 0 ? " is-now" : ""}`;

    const timeEl = document.createElement("span");
    timeEl.className = "hour-time";
    timeEl.textContent = index === 0 ? "Now" : formatHourLabel(hour.time);

    const dotEl = document.createElement("span");
    dotEl.className = "hour-dot";
    dotEl.style.backgroundColor = cat.color;

    const aqiEl = document.createElement("span");
    aqiEl.className = "hour-aqi";
    aqiEl.textContent = typeof hour.us_aqi === "number" ? Math.round(hour.us_aqi) : "--";

    const catEl = document.createElement("span");
    catEl.className = "hour-cat";
    catEl.style.color = cat.color;
    catEl.textContent = cat.label;

    const pmEl = document.createElement("span");
    pmEl.className = "hour-pm";
    pmEl.textContent = typeof hour.pm2_5 === "number" ? `PM2.5: ${hour.pm2_5.toFixed(1)}` : "PM2.5: --";

    card.append(timeEl, dotEl, aqiEl, catEl, pmEl);
    fragment.appendChild(card);
  });

  elements.hourlyStrip.appendChild(fragment);
}

/* --------------------------------------------------------------------------
   9. Native High-DPI Canvas Charts (Zero External Scripts, Strict CSP Safe)
   -------------------------------------------------------------------------- */

function getChartThemeColors() {
  const isLight = document.documentElement.getAttribute("data-theme") === "light";
  return {
    tick: isLight ? "#475569" : "#94a3b8",
    grid: isLight ? "rgba(15, 23, 42, 0.09)" : "rgba(148, 163, 184, 0.14)",
    tooltipBg: isLight ? "#0f172a" : "#020617",
    tooltipBorder: isLight ? "rgba(15, 23, 42, 0.25)" : "rgba(148, 163, 184, 0.35)",
    tooltipText: "#f8fafc",
    tooltipSub: "#94a3b8"
  };
}

function setupHighDpiCanvas(canvas) {
  const rect = canvas.parentElement.getBoundingClientRect();
  const width = Math.max(rect.width || 300, 200);
  const height = Math.max(rect.height || 260, 180);
  const dpr = window.devicePixelRatio || 1;

  canvas.width = Math.floor(width * dpr);
  canvas.height = Math.floor(height * dpr);
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;

  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, width, height };
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function bindChartInteractions() {
  elements.forecastCanvas.addEventListener("mousemove", (event) => {
    const geom = appState.forecastGeometry;
    if (!geom || !geom.points.length) return;

    const rect = elements.forecastCanvas.getBoundingClientRect();
    const mouseX = event.clientX - rect.left;

    let closestIdx = -1;
    let closestDist = Infinity;
    geom.points.forEach((pt, idx) => {
      const dist = Math.abs(mouseX - pt.x);
      if (dist < closestDist) {
        closestDist = dist;
        closestIdx = idx;
      }
    });

    if (closestDist <= 28 && closestIdx !== appState.forecastHoverIndex) {
      appState.forecastHoverIndex = closestIdx;
      renderForecastChart();
    } else if (closestDist > 28 && appState.forecastHoverIndex !== -1) {
      appState.forecastHoverIndex = -1;
      renderForecastChart();
    }
  });

  elements.forecastCanvas.addEventListener("mouseleave", () => {
    if (appState.forecastHoverIndex !== -1) {
      appState.forecastHoverIndex = -1;
      renderForecastChart();
    }
  });

  elements.pollutantCanvas.addEventListener("mousemove", (event) => {
    const geom = appState.pollutantGeometry;
    if (!geom || !geom.bars.length) return;

    const rect = elements.pollutantCanvas.getBoundingClientRect();
    const mouseY = event.clientY - rect.top;

    const hitIndex = geom.bars.findIndex(
      (bar) => mouseY >= bar.y - 6 && mouseY <= bar.y + bar.height + 6
    );

    if (hitIndex !== appState.pollutantHoverIndex) {
      appState.pollutantHoverIndex = hitIndex;
      renderPollutantComparisonChart();
    }
  });

  elements.pollutantCanvas.addEventListener("mouseleave", () => {
    if (appState.pollutantHoverIndex !== -1) {
      appState.pollutantHoverIndex = -1;
      renderPollutantComparisonChart();
    }
  });
}

function activateMetricTab(selectedTab) {
  elements.metricTabs.forEach((t) => {
    const isSelected = t === selectedTab;
    t.classList.toggle("active", isSelected);
    t.setAttribute("aria-selected", isSelected ? "true" : "false");
    t.tabIndex = isSelected ? 0 : -1;
  });

  if (elements.forecastPanel && selectedTab.id) {
    elements.forecastPanel.setAttribute("aria-labelledby", selectedTab.id);
  }

  appState.activeChartMetric = selectedTab.dataset.metric;
  appState.forecastHoverIndex = -1;
  renderForecastChart();
}

function renderForecastScreenReaderTable(metric, metricInfo) {
  if (!elements.forecastSrTbody) return;

  const cityName = appState.location ? appState.location.name : "selected city";
  if (elements.forecastSrCaption) {
    elements.forecastSrCaption.textContent = `24-hour ${metricInfo.label} forecast for ${cityName}`;
  }
  if (elements.forecastSrMetricCol) {
    elements.forecastSrMetricCol.textContent = `${metricInfo.label} (${metricInfo.unit})`;
  }

  elements.forecastSrTbody.replaceChildren();
  const fragment = document.createDocumentFragment();

  appState.forecast24h.forEach((hour, idx) => {
    const tr = document.createElement("tr");

    const timeTd = document.createElement("td");
    timeTd.textContent = idx === 0 ? "Now" : formatHourLabel(hour.time);

    const val = hour[metric];
    const valTd = document.createElement("td");
    if (typeof val === "number") {
      valTd.textContent = metric === "us_aqi" ? String(Math.round(val)) : val.toFixed(1);
    } else {
      valTd.textContent = "Unavailable";
    }

    const catTd = document.createElement("td");
    if (metric === "us_aqi") {
      catTd.textContent = getAqiCategory(val).label;
    } else if (POLLUTANT_META[metric]) {
      catTd.textContent = evaluatePollutantLevel(val, POLLUTANT_META[metric].elevatedLimit).text;
    } else {
      catTd.textContent = "--";
    }

    tr.append(timeTd, valTd, catTd);
    fragment.appendChild(tr);
  });

  elements.forecastSrTbody.appendChild(fragment);
}

function renderForecastChart() {
  if (!elements.forecastCanvas || !appState.forecast24h.length) return;
  elements.chartFallbackMessage.classList.add("hidden");

  const { ctx, width, height } = setupHighDpiCanvas(elements.forecastCanvas);
  const colors = getChartThemeColors();
  const metric = appState.activeChartMetric;

  const metricInfo = {
    us_aqi: { label: "US AQI", unit: "AQI" },
    pm2_5: { label: "PM2.5", unit: "µg/m³" },
    pm10: { label: "PM10", unit: "µg/m³" },
    ozone: { label: "O₃", unit: "µg/m³" }
  }[metric] || { label: metric, unit: "" };

  renderForecastScreenReaderTable(metric, metricInfo);

  const pad = { top: 22, right: 18, bottom: 34, left: 44 };
  const plotW = Math.max(width - pad.left - pad.right, 60);
  const plotH = Math.max(height - pad.top - pad.bottom, 60);

  const rawValues = appState.forecast24h.map((item) =>
    typeof item[metric] === "number" ? item[metric] : null
  );
  const validValues = rawValues.filter((v) => v !== null);
  const maxVal = validValues.length ? Math.max(...validValues) : 50;
  const yMax = Math.max(Math.ceil((maxVal * 1.15) / 10) * 10, 20);

  ctx.clearRect(0, 0, width, height);

  // Horizontal Gridlines & Y-Axis Ticks
  const gridSteps = 4;
  ctx.font = '500 11px "JetBrains Mono", ui-monospace, monospace';
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";

  for (let i = 0; i <= gridSteps; i++) {
    const ratio = i / gridSteps;
    const y = pad.top + plotH - ratio * plotH;
    const tickVal = Math.round(ratio * yMax);

    ctx.strokeStyle = colors.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pad.left, y);
    ctx.lineTo(pad.left + plotW, y);
    ctx.stroke();

    ctx.fillStyle = colors.tick;
    ctx.fillText(String(tickVal), pad.left - 8, y);
  }

  // Compute Point Coordinates
  const total = appState.forecast24h.length;
  const points = appState.forecast24h.map((item, idx) => {
    const x = pad.left + (total > 1 ? (idx / (total - 1)) * plotW : plotW / 2);
    const val = rawValues[idx];
    const y = val !== null ? pad.top + plotH - (val / yMax) * plotH : null;
    return {
      x,
      y,
      val,
      label: idx === 0 ? "Now" : formatHourLabel(item.time),
      color: metric === "us_aqi" ? getAqiCategory(val).color : "#38bdf8"
    };
  });

  appState.forecastGeometry = { points, pad, plotW, plotH };

  // X-Axis Labels (up to 7 evenly spaced labels)
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  ctx.fillStyle = colors.tick;
  const tickEvery = Math.max(Math.ceil(total / 7), 1);
  points.forEach((pt, idx) => {
    if (idx % tickEvery === 0 || idx === total - 1) {
      ctx.fillText(pt.label, pt.x, pad.top + plotH + 10);
    }
  });

  // Draw Smooth Area Fill + Line across valid points
  const validPts = points.filter((p) => p.y !== null);
  if (validPts.length > 1) {
    const gradient = ctx.createLinearGradient(0, pad.top, 0, pad.top + plotH);
    gradient.addColorStop(0, "rgba(56, 189, 248, 0.34)");
    gradient.addColorStop(1, "rgba(56, 189, 248, 0.0)");

    ctx.beginPath();
    ctx.moveTo(validPts[0].x, pad.top + plotH);
    ctx.lineTo(validPts[0].x, validPts[0].y);
    for (let i = 0; i < validPts.length - 1; i++) {
      const midX = (validPts[i].x + validPts[i + 1].x) / 2;
      const midY = (validPts[i].y + validPts[i + 1].y) / 2;
      ctx.quadraticCurveTo(validPts[i].x, validPts[i].y, midX, midY);
    }
    const last = validPts[validPts.length - 1];
    ctx.lineTo(last.x, last.y);
    ctx.lineTo(last.x, pad.top + plotH);
    ctx.closePath();
    ctx.fillStyle = gradient;
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(validPts[0].x, validPts[0].y);
    for (let i = 0; i < validPts.length - 1; i++) {
      const midX = (validPts[i].x + validPts[i + 1].x) / 2;
      const midY = (validPts[i].y + validPts[i + 1].y) / 2;
      ctx.quadraticCurveTo(validPts[i].x, validPts[i].y, midX, midY);
    }
    ctx.lineTo(last.x, last.y);
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 2.5;
    ctx.stroke();
  }

  // Draw Data Points
  validPts.forEach((pt) => {
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 3.2, 0, Math.PI * 2);
    ctx.fillStyle = pt.color;
    ctx.fill();
  });

  // Hover Indicator & Floating Tooltip
  const hoverIdx = appState.forecastHoverIndex;
  if (hoverIdx >= 0 && points[hoverIdx] && points[hoverIdx].y !== null) {
    const pt = points[hoverIdx];

    // Vertical hairline
    ctx.strokeStyle = "rgba(56, 189, 248, 0.45)";
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(pt.x, pad.top);
    ctx.lineTo(pt.x, pad.top + plotH);
    ctx.stroke();
    ctx.setLineDash([]);

    // Active dot highlight
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 6, 0, Math.PI * 2);
    ctx.fillStyle = pt.color;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();

    // Tooltip Card
    const formattedVal = metric === "us_aqi" ? Math.round(pt.val) : pt.val.toFixed(1);
    const titleText = `${pt.label}`;
    const valueText = `${metricInfo.label}: ${formattedVal} ${metricInfo.unit}`;

    ctx.font = '600 11px "Plus Jakarta Sans", system-ui, sans-serif';
    const boxW = Math.max(ctx.measureText(valueText).width, ctx.measureText(titleText).width) + 22;
    const boxH = 44;
    const boxX = Math.min(Math.max(pt.x - boxW / 2, 8), width - boxW - 8);
    const boxY = Math.max(pt.y - boxH - 12, 6);

    drawRoundedRect(ctx, boxX, boxY, boxW, boxH, 8);
    ctx.fillStyle = colors.tooltipBg;
    ctx.fill();
    ctx.strokeStyle = colors.tooltipBorder;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillStyle = colors.tooltipSub;
    ctx.fillText(titleText, boxX + 10, boxY + 7);
    ctx.fillStyle = colors.tooltipText;
    ctx.fillText(valueText, boxX + 10, boxY + 23);
  }
}

function renderPollutantComparisonChart() {
  if (!elements.pollutantCanvas || !appState.airData) return;

  const { ctx, width, height } = setupHighDpiCanvas(elements.pollutantCanvas);
  const colors = getChartThemeColors();
  const current = appState.airData.current;
  const keys = Object.keys(POLLUTANT_META);

  const items = keys.map((key) => {
    const meta = POLLUTANT_META[key];
    const val = current[key];
    const pct = typeof val === "number" ? (val / meta.elevatedLimit) * 100 : 0;
    const status = evaluatePollutantLevel(val, meta.elevatedLimit);
    return {
      key,
      label: meta.label,
      pct: Number(pct.toFixed(1)),
      rawVal: val,
      color: status.color
    };
  });

  const maxPct = Math.max(100, ...items.map((item) => Math.ceil(item.pct / 25) * 25));
  const pad = { top: 12, right: 44, bottom: 28, left: 50 };
  const plotW = Math.max(width - pad.left - pad.right, 60);
  const plotH = Math.max(height - pad.top - pad.bottom, 80);

  ctx.clearRect(0, 0, width, height);

  // Vertical Percentage Gridlines
  const gridSteps = 4;
  ctx.font = '500 11px "JetBrains Mono", ui-monospace, monospace';
  ctx.textAlign = "center";
  ctx.textBaseline = "top";

  for (let i = 0; i <= gridSteps; i++) {
    const ratio = i / gridSteps;
    const x = pad.left + ratio * plotW;
    const tickPct = Math.round(ratio * maxPct);

    ctx.strokeStyle = colors.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, pad.top);
    ctx.lineTo(x, pad.top + plotH);
    ctx.stroke();

    ctx.fillStyle = colors.tick;
    ctx.fillText(`${tickPct}%`, x, pad.top + plotH + 8);
  }

  // Horizontal Bars
  const rowHeight = plotH / items.length;
  const barHeight = Math.min(22, rowHeight * 0.56);
  const bars = [];

  items.forEach((item, idx) => {
    const y = pad.top + idx * rowHeight + (rowHeight - barHeight) / 2;
    const barW = Math.max((Math.min(item.pct, maxPct) / maxPct) * plotW, item.pct > 0 ? 6 : 0);

    // Pollutant label on Y axis
    ctx.font = '700 12px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillStyle = colors.tick;
    ctx.fillText(item.label, pad.left - 10, y + barHeight / 2);

    // Track background
    drawRoundedRect(ctx, pad.left, y, plotW, barHeight, 6);
    ctx.fillStyle = colors.grid;
    ctx.fill();

    // Colored fill bar
    if (barW > 0) {
      drawRoundedRect(ctx, pad.left, y, barW, barHeight, 6);
      ctx.fillStyle = item.color;
      ctx.fill();
    }

    // Percentage value label to the right of the track
    ctx.font = '600 11px "JetBrains Mono", ui-monospace, monospace';
    ctx.textAlign = "left";
    ctx.fillStyle = colors.tick;
    ctx.fillText(`${Math.round(item.pct)}%`, pad.left + plotW + 8, y + barHeight / 2);

    bars.push({ y, height: barHeight, item });
  });

  appState.pollutantGeometry = { bars };

  // Hover Tooltip on Bar
  const hoverIdx = appState.pollutantHoverIndex;
  if (hoverIdx >= 0 && bars[hoverIdx]) {
    const { y, height: bh, item } = bars[hoverIdx];
    const valStr = typeof item.rawVal === "number" ? `${formatPollutantValue(item.rawVal)} µg/m³` : "N/A";
    const text = `${item.label}: ${item.pct}% of threshold (${valStr})`;

    ctx.font = '600 11px "Plus Jakarta Sans", system-ui, sans-serif';
    const boxW = ctx.measureText(text).width + 20;
    const boxH = 28;
    const boxX = Math.min(pad.left + 8, width - boxW - 8);
    const boxY = Math.max(y - boxH - 4, 4);

    drawRoundedRect(ctx, boxX, boxY, boxW, boxH, 7);
    ctx.fillStyle = colors.tooltipBg;
    ctx.fill();
    ctx.strokeStyle = colors.tooltipBorder;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillStyle = colors.tooltipText;
    ctx.fillText(text, boxX + 10, boxY + boxH / 2);

    // Subtle highlight outline around hovered bar row
    drawRoundedRect(ctx, pad.left - 2, y - 2, plotW + 4, bh + 4, 7);
    ctx.strokeStyle = item.color;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
}

/* --------------------------------------------------------------------------
   10. UI Utilities: Autocomplete, Status Banner, Formatting & Theme
   -------------------------------------------------------------------------- */

function renderSuggestions(locations) {
  elements.suggestionsList.replaceChildren();
  if (!locations.length) {
    hideSuggestions();
    return;
  }

  locations.forEach((loc) => {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "suggestion-item";

    const left = document.createElement("span");
    left.className = "suggestion-main";
    left.textContent = loc.name;

    const right = document.createElement("span");
    right.className = "suggestion-sub";
    right.textContent = [loc.admin1, loc.country].filter(Boolean).join(", ");

    btn.append(left, right);
    btn.addEventListener("click", () => {
      elements.cityInput.value = loc.name;
      hideSuggestions();
      loadAirQualityForLocation(loc);
    });

    li.appendChild(btn);
    elements.suggestionsList.appendChild(li);
  });

  elements.suggestionsList.classList.remove("hidden");
}

function hideSuggestions() {
  elements.suggestionsList.classList.add("hidden");
}

function showStatus(message, type = "info", showSpinner = false) {
  elements.statusBanner.className = `status-banner ${type}`;
  elements.statusMessage.textContent = message;
  elements.statusSpinner.classList.toggle("hidden", !showSpinner);
  elements.statusBanner.classList.remove("hidden");
}

function hideStatus() {
  elements.statusBanner.classList.add("hidden");
}

function highlightActiveQuickCity(cityName) {
  elements.quickCityBtns.forEach((btn) => {
    const isMatch = btn.dataset.city.toLowerCase() === String(cityName).toLowerCase();
    btn.classList.toggle("active", isMatch);
  });
}

function formatPollutantValue(val) {
  return val >= 100 ? Math.round(val).toString() : val.toFixed(1);
}

function formatHourLabel(isoString) {
  if (!isoString || !isoString.includes("T")) return "--";
  return isoString.split("T")[1].slice(0, 5);
}

function formatDisplayTime(isoString) {
  if (!isoString) return "--";
  return isoString.replace("T", " ");
}

function initTheme() {
  const savedTheme = localStorage.getItem("aircare_theme") || "dark";
  applyTheme(savedTheme);
}

function toggleTheme() {
  const current = document.documentElement.getAttribute("data-theme");
  const next = current === "light" ? "dark" : "light";
  applyTheme(next);
  localStorage.setItem("aircare_theme", next);

  if (appState.airData) {
    renderForecastChart();
    renderPollutantComparisonChart();
  }
}

function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  const isLight = theme === "light";
  elements.themeIconSun.classList.toggle("hidden", !isLight);
  elements.themeIconMoon.classList.toggle("hidden", isLight);
}

function saveLocation(loc) {
  try {
    localStorage.setItem("aircare_last_location", JSON.stringify(loc));
  } catch {
    // Ignore storage quota errors cleanly
  }
}

function loadSavedLocation() {
  try {
    const raw = localStorage.getItem("aircare_last_location");
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.latitude === "number" && typeof parsed.longitude === "number" && parsed.name) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}
