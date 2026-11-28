# AirCare AI — Urban Air Quality Assistant

**AirCare AI** is a responsive, zero-dependency web application built with **HTML, CSS, and JavaScript** for the **PromptWars Challenge 06: Urban Air Quality Assistant**. It fetches real-time air quality data and 24-hour forecasts from the free **Open-Meteo** APIs without requiring an API key.

---

## Architecture Overview

```text
AirCare-AI/
├── index.html   # Main dashboard UI, semantic landmarks, strict CSP, and ARIA controls
├── style.css    # Responsive 12-column CSS grid, dark/light themes, and focus styles
├── script.js    # Input validation, AbortController fetches, 5-min cache, health engine, and Canvas charts
├── test.html    # Standalone automated browser unit test runner
├── tests.js     # Unit test suites for validation, AQI categories, 24h slicing, and cache TTL
└── README.md    # Architecture, security, accessibility, and run instructions
```

### Data Flow
1. **City Resolution**: `geocodeCity()` queries `https://geocoding-api.open-meteo.com/v1/search` (or the browser Geolocation API provides GPS coordinates).
2. **Coordinate Caching**: `loadAirQualityForLocation()` checks `sessionStorage` for a fresh (< 5 minutes) response keyed by coordinates rounded to 2 decimal places (`aircare_aqi_<lat>_<lon>`).
3. **Live Air Quality Fetch**: On a cache miss, it fetches live `current` and 2-day `hourly` data (`timezone=auto`, `forecast_days=2`) from `https://air-quality-api.open-meteo.com/v1/air-quality`.
4. **Processing & Visualization**:
   - `getAqiCategory()` maps US AQI into **Good** (`0–50`), **Moderate** (`51–100`), **Poor** (`101–200`), or **Hazardous** (`201+`).
   - `extractNext24Hours()` slices the upcoming 24 hours from the location's current local hour.
   - `renderHealthRecommendations()` tailors outdoor activity, exercise, and mask guidance to the selected user profile (*General Public*, *Asthma / Sensitive*, *Children & Seniors*, *Outdoor Athletes*).
   - Native high-DPI `<canvas>` charts (`renderForecastChart` and `renderPollutantComparisonChart`) display interactive 24-hour trends and pollutant risk ratios.

---

## Security & Efficiency Measures

- **Strict Content Security Policy (CSP)**: Both `index.html` and `test.html` enforce `<meta http-equiv="Content-Security-Policy">` restricting `script-src` and `style-src` strictly to `'self'` (no external CDNs or inline scripts/styles) and `connect-src` exclusively to `https://geocoding-api.open-meteo.com` and `https://air-quality-api.open-meteo.com`.
- **XSS Prevention**: Zero `innerHTML`, `outerHTML`, or `insertAdjacentHTML` usage anywhere in `script.js` or `tests.js`. All dynamic DOM updates use `textContent` and `document.createElement`.
- **Input Sanitization & Validation**: `validateCityQuery()` trims and normalizes whitespace, enforces `2–60` characters, and restricts queries to letters (including accented Unicode letters), spaces, hyphens, commas, and periods.
- **Request Cancellation & Debouncing**: Separate `AbortController` instances cancel superseded autocomplete and dashboard requests during rapid typing or quick-check clicks, paired with a 300ms input debounce and 300ms submit cooldown.
- **5-Minute `sessionStorage` Cache**: Keyed by rounded coordinates (`toFixed(2)`) to avoid redundant network requests when revisiting recent cities.

---

## Accessibility Features

- **Semantic Landmarks & Skip Link**: Uses `<header>`, `<nav>`, `<main>`, `<section>`, `<article>`, and `<footer>`, plus a keyboard-accessible **Skip to main dashboard** link.
- **Keyboard Focus Visibility**: High-contrast `:focus-visible` outlines across all buttons, inputs, quick-city pills, autocomplete items, and tabs.
- **Live Announcements**: `aria-live="polite"` on both `#status-banner` (`role="status"`, `aria-atomic="true"`) and the main `.hero-aqi-card` AQI results section.
- **Accessible Forecast Tablist & Screen-Reader Table**:
  - The 24-hour forecast metric switcher uses `role="tablist"`, `role="tab"`, `aria-selected`, `aria-controls`, roving `tabindex`, and `ArrowLeft`/`ArrowRight`/`Home`/`End` keyboard navigation.
  - A visually hidden `<table id="forecast-sr-table" class="sr-only">` stays synchronized with the active forecast metric for screen readers.

---

## How to Run the App and Tests

### 1. Start a Local Static Server
From the `AirCare-AI` project folder, run:

```powershell
python -m http.server 8080 --bind 127.0.0.1
```

*(Any static file server such as VS Code Live Server or `npx serve` also works.)*

### 2. Open the Dashboard
Visit:
- **`http://127.0.0.1:8080/index.html`** (or `http://127.0.0.1:8080/`)

### 3. Run the Automated Browser Tests
Visit:
- **`http://127.0.0.1:8080/test.html`**

Click **Re-run Tests** at any time to re-verify input validation, AQI boundary thresholds, 24-hour data extraction, `sessionStorage` cache expiration, and pollutant helpers.
