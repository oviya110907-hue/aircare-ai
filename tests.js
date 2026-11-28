/**
 * ============================================================================
 * AirCare AI — Standalone Browser Unit Test Suite
 * Tests core helpers exported globally from script.js without external libraries.
 * ============================================================================
 */

"use strict";

function assertEqual(actual, expected, label) {
  if (actual !== expected) {
    throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function assertTrue(condition, label) {
  if (!condition) {
    throw new Error(`${label}: expected truthy value, got ${JSON.stringify(condition)}`);
  }
}

function runSuite(suiteTitle, tests) {
  const results = tests.map((testCase) => {
    try {
      testCase.fn();
      return { name: testCase.name, passed: true, detail: "Assertion satisfied" };
    } catch (err) {
      return { name: testCase.name, passed: false, detail: err.message || String(err) };
    }
  });
  return { suiteTitle, results };
}

function buildTestSuites() {
  return [
    runSuite("1. Input Sanitization & Validation (validateCityQuery)", [
      {
        name: "Trims leading/trailing spaces and collapses internal whitespace",
        fn: () => {
          const res = validateCityQuery("   New    York   ");
          assertTrue(res.valid, "valid");
          assertEqual(res.value, "New York", "normalized value");
        }
      },
      {
        name: "Accepts accented letters, hyphens, commas, and periods",
        fn: () => {
          assertTrue(validateCityQuery("São Paulo").valid, "São Paulo");
          assertTrue(validateCityQuery("St. Louis, US").valid, "St. Louis, US");
          assertTrue(validateCityQuery("Winston-Salem").valid, "Winston-Salem");
        }
      },
      {
        name: "Blocks empty or whitespace-only queries",
        fn: () => {
          const res = validateCityQuery("   ");
          assertEqual(res.valid, false, "valid flag");
          assertTrue(res.error.length > 0, "error message");
        }
      },
      {
        name: "Enforces minimum 2-character and maximum 60-character length",
        fn: () => {
          assertEqual(validateCityQuery("A").valid, false, "1 char rejected");
          assertEqual(validateCityQuery("A".repeat(60)).valid, true, "60 chars allowed");
          assertEqual(validateCityQuery("A".repeat(61)).valid, false, "61 chars rejected");
        }
      },
      {
        name: "Blocks numbers, HTML tags, SQL-like punctuation, and symbol-only input",
        fn: () => {
          assertEqual(validateCityQuery("London123").valid, false, "digits rejected");
          assertEqual(validateCityQuery("<script>alert(1)</script>").valid, false, "HTML rejected");
          assertEqual(validateCityQuery("Tokyo;DROP").valid, false, "semicolon rejected");
          assertEqual(validateCityQuery("---").valid, false, "punctuation-only rejected");
        }
      }
    ]),

    runSuite("2. AQI Category Thresholds (getAqiCategory)", [
      {
        name: "Maps 0 and 50 to Good",
        fn: () => {
          assertEqual(getAqiCategory(0).label, "Good", "AQI 0");
          assertEqual(getAqiCategory(50).label, "Good", "AQI 50");
        }
      },
      {
        name: "Maps 51 and 100 to Moderate",
        fn: () => {
          assertEqual(getAqiCategory(51).label, "Moderate", "AQI 51");
          assertEqual(getAqiCategory(100).label, "Moderate", "AQI 100");
        }
      },
      {
        name: "Maps 101 and 200 to Poor",
        fn: () => {
          assertEqual(getAqiCategory(101).label, "Poor", "AQI 101");
          assertEqual(getAqiCategory(200).label, "Poor", "AQI 200");
        }
      },
      {
        name: "Maps 201+ to Hazardous",
        fn: () => {
          assertEqual(getAqiCategory(201).label, "Hazardous", "AQI 201");
          assertEqual(getAqiCategory(350).label, "Hazardous", "AQI 350");
        }
      },
      {
        name: "Handles null, undefined, and NaN gracefully as Unavailable",
        fn: () => {
          assertEqual(getAqiCategory(null).key, "unknown", "null AQI");
          assertEqual(getAqiCategory(undefined).key, "unknown", "undefined AQI");
          assertEqual(getAqiCategory(Number.NaN).key, "unknown", "NaN AQI");
        }
      }
    ]),

    runSuite("3. 24-Hour Forecast Extraction (extractNext24Hours)", [
      {
        name: "Slices exactly 24 consecutive hours starting from current local hour",
        fn: () => {
          const times = [];
          const aqis = [];
          for (let h = 0; h < 48; h++) {
            const day = h < 24 ? "2026-11-28" : "2026-11-29";
            const hour = String(h % 24).padStart(2, "0");
            times.push(`${day}T${hour}:00`);
            aqis.push(20 + h);
          }
          const hourly = {
            time: times,
            us_aqi: aqis,
            pm2_5: aqis.map((v) => v * 0.5)
          };

          const sliced = extractNext24Hours(hourly, "2026-11-28T14:15");
          assertEqual(sliced.length, 24, "length");
          assertEqual(sliced[0].time, "2026-11-28T14:00", "start hour");
          assertEqual(sliced[0].us_aqi, 34, "start AQI");
          assertEqual(sliced[23].time, "2026-11-29T13:00", "end hour");
        }
      },
      {
        name: "Falls back to index 0 if current time does not match hourly series",
        fn: () => {
          const sliced = extractNext24Hours(
            { time: ["2026-11-28T00:00", "2026-11-28T01:00"], us_aqi: [42, 45] },
            "2026-12-01T10:00"
          );
          assertEqual(sliced.length, 2, "fallback length");
          assertEqual(sliced[0].us_aqi, 42, "fallback first AQI");
        }
      },
      {
        name: "Returns empty array when hourly.time is missing or empty",
        fn: () => {
          assertEqual(extractNext24Hours({ time: [] }, "2026-11-28T10:00").length, 0, "empty");
        }
      }
    ]),

    runSuite("4. SessionStorage Cache & TTL Logic", [
      {
        name: "Rounds coordinates to 2 decimal places in cache key",
        fn: () => {
          const key = buildAirQualityCacheKey(51.5074, -0.1278);
          assertEqual(key, "aircare_aqi_51.51_-0.13", "rounded coordinate key");
        }
      },
      {
        name: "Returns fresh cached entry within 5-minute TTL window",
        fn: () => {
          const testKey = "aircare_test_fresh";
          sessionStorage.removeItem(testKey);
          writeSessionCache(testKey, { current: { us_aqi: 44 } });

          const hit = readSessionCache(testKey);
          assertTrue(hit !== null, "cache hit");
          assertEqual(hit.current.us_aqi, 44, "cached AQI value");
          sessionStorage.removeItem(testKey);
        }
      },
      {
        name: "Expires and removes cache entries older than 5 minutes",
        fn: () => {
          const testKey = "aircare_test_expired";
          const expiredPayload = {
            timestamp: Date.now() - CACHE_TTL_MS - 1000,
            data: { current: { us_aqi: 88 } }
          };
          sessionStorage.setItem(testKey, JSON.stringify(expiredPayload));

          const miss = readSessionCache(testKey);
          assertEqual(miss, null, "expired cache returns null");
          assertEqual(sessionStorage.getItem(testKey), null, "expired key removed");
        }
      },
      {
        name: "Handles corrupted JSON in sessionStorage without throwing",
        fn: () => {
          const testKey = "aircare_test_corrupt";
          sessionStorage.setItem(testKey, "{not-valid-json");
          assertEqual(readSessionCache(testKey), null, "corrupt JSON returns null");
          sessionStorage.removeItem(testKey);
        }
      }
    ]),

    runSuite("5. Pollutant Assessment Helpers", [
      {
        name: "Evaluates pollutant levels across Low, Moderate, Elevated, and High",
        fn: () => {
          assertEqual(evaluatePollutantLevel(10, 35).text, "Low", "Low");
          assertEqual(evaluatePollutantLevel(25, 35).text, "Moderate", "Moderate");
          assertEqual(evaluatePollutantLevel(45, 35).text, "Elevated", "Elevated");
          assertEqual(evaluatePollutantLevel(70, 35).text, "High", "High");
        }
      },
      {
        name: "Identifies dominant pollutant by highest ratio to threshold",
        fn: () => {
          const dominant = findDominantPollutant({
            pm2_5: 10,
            pm10: 20,
            carbon_monoxide: 500,
            nitrogen_dioxide: 180,
            ozone: 40
          });
          assertEqual(dominant, "NO₂", "dominant pollutant");
        }
      }
    ])
  ];
}

function renderTestResults() {
  const suites = buildTestSuites();
  const container = document.getElementById("test-suites-container");
  const totalEl = document.getElementById("summary-total");
  const passedEl = document.getElementById("summary-passed");
  const failedEl = document.getElementById("summary-failed");
  const statusEl = document.getElementById("summary-status");

  container.replaceChildren();

  let total = 0;
  let passed = 0;
  let failed = 0;

  suites.forEach((suite) => {
    const card = document.createElement("section");
    card.className = "card test-suite-card";

    const header = document.createElement("div");
    header.className = "card-header";
    const h2 = document.createElement("h2");
    h2.textContent = suite.suiteTitle;
    header.appendChild(h2);

    const list = document.createElement("ul");
    list.className = "test-list";

    suite.results.forEach((res) => {
      total += 1;
      if (res.passed) {
        passed += 1;
      } else {
        failed += 1;
      }

      const li = document.createElement("li");
      li.className = `test-row${res.passed ? "" : " test-row-fail"}`;

      const left = document.createElement("div");
      const nameDiv = document.createElement("div");
      nameDiv.className = "test-name";
      nameDiv.textContent = res.name;

      const detailDiv = document.createElement("div");
      detailDiv.className = "test-detail";
      detailDiv.textContent = res.detail;

      left.append(nameDiv, detailDiv);

      const badge = document.createElement("span");
      badge.className = `test-badge ${res.passed ? "test-badge-pass" : "test-badge-fail"}`;
      badge.textContent = res.passed ? "PASS" : "FAIL";

      li.append(left, badge);
      list.appendChild(li);
    });

    card.append(header, list);
    container.appendChild(card);
  });

  totalEl.textContent = String(total);
  passedEl.textContent = String(passed);
  failedEl.textContent = String(failed);
  statusEl.textContent = failed === 0 ? "ALL PASS" : `${failed} FAILED`;
  statusEl.className = `test-stat-value ${failed === 0 ? "test-stat-pass" : "test-stat-fail"}`;
}

document.addEventListener("DOMContentLoaded", () => {
  const themeBtn = document.getElementById("theme-toggle");
  if (themeBtn) {
    themeBtn.addEventListener("click", toggleTheme);
  }

  const rerunBtn = document.getElementById("rerun-tests-btn");
  if (rerunBtn) {
    rerunBtn.addEventListener("click", renderTestResults);
  }

  renderTestResults();
});
