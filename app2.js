const LOC_API = "https://countriesnow.space/api/v0.1";   // country / state / city lists (no key needed)
const GEO_API = "https://geocoding-api.open-meteo.com/v1/search"; // city -> lat/lon (no key needed)
const AQ_API  = "https://air-quality-api.open-meteo.com/v1/air-quality"; // live air quality (no key needed)

const CATS = [[50,"Good","#2e9e4f"],[100,"Satisfactory","#8fb81f"],[200,"Moderate","#e0a800"],[300,"Poor","#f08a00"],[400,"Very Poor","#e03c31"],[999,"Severe","#8b1d2c"]];
const cat = a => CATS.find(c => a <= c[0]);
const $ = id => document.getElementById(id);

let aqi = 0, city = "", pols = null, series = [], labels = [], updated = "";
let ISO = {};          // country name -> ISO2 code
let reqId = 0;         // ignores stale responses when the user changes dropdowns quickly

const setStatus = t => { $("status").textContent = t || ""; };

// ---------- Indian AQI (CPCB) from PM2.5 / PM10 ----------
const BP_PM25 = [[0,30,0,50],[31,60,51,100],[61,90,101,200],[91,120,201,300],[121,250,301,400],[251,500,401,500]];
const BP_PM10 = [[0,50,0,50],[51,100,51,100],[101,250,101,200],[251,350,201,300],[351,430,301,400],[431,600,401,500]];

function subIndex(v, bp) {
  if (v == null || isNaN(v)) return 0;
  for (const [cl, ch, il, ih] of bp) {
    if (v <= ch) return Math.round(il + (v - cl) * (ih - il) / (ch - cl));
  }
  return 500;
}
const calcAQI = (pm25, pm10) => Math.max(subIndex(pm25, BP_PM25), subIndex(pm10, BP_PM10));

// ---------- Location dropdowns ----------
async function getJSON(url, body) {
  const opt = body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {};
  const r = await fetch(url, opt);
  if (!r.ok) throw new Error("HTTP " + r.status);
  const j = await r.json();
  if (j.error) throw new Error(j.msg || "API error");
  return j;
}

function fill(sel, items, placeholder, preselect) {
  sel.innerHTML = "";
  const first = document.createElement("option");
  first.value = ""; first.textContent = placeholder;
  sel.appendChild(first);
  items.forEach(name => {
    const o = document.createElement("option");
    o.value = name; o.textContent = name;
    sel.appendChild(o);
  });
  sel.disabled = items.length === 0;
  if (preselect && items.includes(preselect)) sel.value = preselect;
}

async function loadCountries() {
  setStatus("Loading countries...");
  const j = await getJSON(LOC_API + "/countries/iso");
  ISO = {};
  j.data.forEach(c => { ISO[c.name] = c.Iso2; });
  fill($("country"), Object.keys(ISO).sort(), "Select country");
  setStatus("");
}

async function loadStates(country, preselect) {
  fill($("state"), [], "Loading states...");
  fill($("city"), [], "Select city");
  setStatus("Loading states...");
  try {
    const j = await getJSON(LOC_API + "/countries/states", { country });
    const states = (j.data.states || []).map(s => s.name).sort();
    if (states.length) {
      fill($("state"), states, "Select state", preselect);
      setStatus("");
    } else {
      // Country without states: load its cities directly
      fill($("state"), [], "No states");
      await loadCities(country, null);
    }
  } catch (e) {
    fill($("state"), [], "No states");
    await loadCities(country, null);
  }
}

async function loadCities(country, state, preselect) {
  fill($("city"), [], "Loading cities...");
  setStatus("Loading cities...");
  try {
    const j = state
      ? await getJSON(LOC_API + "/countries/state/cities", { country, state })
      : await getJSON(LOC_API + "/countries/cities", { country });
    const cities = [...new Set(j.data)].sort();
    fill($("city"), cities, cities.length ? "Select city" : "No cities found", preselect);
    setStatus(cities.length ? "" : "No cities found for this selection.");
  } catch (e) {
    console.error(e);
    fill($("city"), [], "Select city");
    setStatus("Could not load cities. Try another state or retry.");
  }
}

// ---------- Geocoding ----------
async function geocode(name, iso2, state) {
  const j = await getJSON(`${GEO_API}?name=${encodeURIComponent(name)}&count=20&language=en&format=json`);
  let res = j.results || [];
  const sameCountry = res.filter(x => x.country_code === iso2);
  if (sameCountry.length) res = sameCountry;
  if (state && res.length) {
    const sn = state.toLowerCase();
    const m = res.find(x => x.admin1 && (x.admin1.toLowerCase().includes(sn) || sn.includes(x.admin1.toLowerCase())));
    if (m) return m;
  }
  return res[0] || null;
}

// ---------- Live AQI ----------
async function loadAQI(lat, lon, label, myReq) {
  const url = AQ_API + `?latitude=${lat}&longitude=${lon}`
    + "&current=pm10,pm2_5,carbon_monoxide,nitrogen_dioxide,sulphur_dioxide,ozone"
    + "&hourly=pm10,pm2_5&past_days=1&forecast_days=1&timezone=auto";
  const j = await getJSON(url);
  if (myReq !== reqId) return;   // user already picked something else

  const c = j.current;
  if (c.pm2_5 == null && c.pm10 == null) throw new Error("No air quality data for this location");

  city = label;
  aqi = calcAQI(c.pm2_5, c.pm10);
  pols = [
    ["PM2.5", Math.round(c.pm2_5), "µg/m³"],
    ["PM10", Math.round(c.pm10), "µg/m³"],
    ["NO₂", Math.round(c.nitrogen_dioxide), "µg/m³"],
    ["O₃", Math.round(c.ozone), "µg/m³"],
    ["CO", (c.carbon_monoxide / 1000).toFixed(1), "mg/m³"],
    ["SO₂", Math.round(c.sulphur_dioxide), "µg/m³"]
  ];

  const h = j.hourly;
  let idx = h.time.indexOf(c.time.slice(0, 13) + ":00");
  if (idx < 0) idx = Math.min(24, h.time.length - 1);
  const from = Math.max(0, idx - 23);
  series = []; labels = [];
  for (let i = from; i <= idx; i++) {
    series.push(Math.max(1, calcAQI(h.pm2_5[i], h.pm10[i])));
    labels.push(h.time[i].slice(11, 16));
  }
  updated = c.time.slice(11, 16);
  render();
}

async function onCityPicked() {
  const country = $("country").value, state = $("state").value, name = $("city").value;
  if (!country || !name) return;
  const myReq = ++reqId;
  const label = state ? `${name}, ${state}` : `${name}, ${country}`;
  $("sub").textContent = label + " · Loading live data...";
  setStatus("");
  try {
    const place = await geocode(name, ISO[country], state);
    if (myReq !== reqId) return;
    if (!place) {
      $("sub").textContent = label + " · Location not found";
      setStatus("Could not find coordinates for this city. Try a nearby/larger city.");
      return;
    }
    await loadAQI(place.latitude, place.longitude, label, myReq);
  } catch (e) {
    console.error(e);
    if (myReq !== reqId) return;
    $("sub").textContent = label + " · Could not load live data";
    setStatus("Could not load live data. Check your internet and try again.");
  }
}

// ---------- UI ----------
function advice(a) {
  if (a <= 50) return ["Air is clean. Enjoy outdoor activities.", "Good time to ventilate your home."];
  if (a <= 100) return ["Fine for most people.", "Very sensitive people should watch for symptoms."];
  if (a <= 200) return ["Sensitive groups: reduce long outdoor exertion.", "Asthma patients should keep inhalers handy.", "Prefer indoor exercise if you feel irritation."];
  if (a <= 300) return ["Wear an N95 mask outdoors.", "Avoid outdoor workouts; keep windows closed.", "Children and elderly should stay indoors."];
  return ["Health alert: stay indoors as much as possible.", "Use an air purifier and N95/FFP2 mask if you must go out.", "Postpone outdoor exercise; seek care if breathless."];
}

function drawTrend() {
  const n = series.length;
  if (n < 2) { $("trend").innerHTML = ""; return; }
  const mx = Math.max(...series, aqi) * 1.1, W = 360, H = 150, p = 22;
  const x = i => p + i * (W - p - 8) / (n - 1);
  const y = v => H - 18 - (v / mx) * (H - 34);
  const d = series.map((v, i) => (i ? "L" : "M") + x(i).toFixed(1) + " " + y(v).toFixed(1)).join(" ");
  const c = cat(aqi)[2];
  let s = `<path d="${d} L${x(n - 1)} ${H - 18} L${x(0)} ${H - 18}Z" fill="${c}" opacity=".15"/>`
        + `<path d="${d}" fill="none" stroke="${c}" stroke-width="2.5" stroke-linejoin="round"/>`;
  [0, Math.round((n - 1) / 4), Math.round((n - 1) / 2), Math.round(3 * (n - 1) / 4), n - 1].forEach(i => {
    s += `<text x="${x(i)}" y="${H - 4}" text-anchor="middle">${labels[i]}</text>`;
  });
  s += `<text x="2" y="${y(series[0]) - 4}">${Math.round(series[0])}</text>`
     + `<text x="${W - 8}" y="${y(series[n - 1]) - 6}" text-anchor="end">${Math.round(series[n - 1])}</text>`;
  $("trend").innerHTML = s;
}

function render() {
  const c = cat(aqi);
  $("aqi").textContent = aqi; $("aqi").style.color = c[2];
  $("cat").textContent = c[1]; $("cat").style.background = c[2];
  $("sub").textContent = city + " · Updated " + updated + " (live)";
  $("ptr").style.left = Math.min(aqi / 500 * 100, 100) + "%";
  $("simv").textContent = aqi; $("sim").value = aqi;
  if (pols) {
    $("pols").innerHTML = pols.map(p => `<div class="poll"><span>${p[0]}</span><b>${p[1]}</b><span>${p[2]}</span></div>`).join("");
  }
  $("adv").innerHTML = advice(aqi).map(t => `<li>${t}</li>`).join("");
  drawTrend();
}

// ---------- Chat ----------
function say(t, who) {
  const d = document.createElement("div");
  d.className = "m " + who; d.textContent = t;
  $("log").appendChild(d); $("log").scrollTop = 1e9;
}

// Replace with a real Gen AI call (via your backend) when ready.
async function askAI(q) {
  if (!city) return "Please select a country, state and city first.";
  const s = q.toLowerCase(), c = cat(aqi)[1], a = aqi;
  if (/mask|n95/.test(s)) return a > 150 ? `AQI is ${a} (${c}) in ${city}. Yes, wear an N95 outdoors.` : `At AQI ${a}, a mask isn’t essential unless you are sensitive.`;
  if (/run|exercise|jog|gym|walk/.test(s)) return a > 150 ? "Skip outdoor exercise today. Try indoor workouts instead." : "Outdoor exercise is okay. Prefer early morning or evening.";
  if (/child|kid|school|baby/.test(s)) return a > 200 ? "Keep children indoors and avoid outdoor play today." : "Short outdoor play is fine. Watch for coughing or irritation.";
  if (/asthma|lung|breath/.test(s)) return a > 100 ? "Keep your inhaler handy, limit outdoor time, and consult your doctor if symptoms worsen." : "Air is acceptable, but stay alert to symptoms.";
  if (/window|ventilat|purifier|home|indoor/.test(s)) return a > 200 ? "Keep windows closed and run a HEPA purifier." : "Ventilate during the cleanest hours, usually afternoon.";
  if (/best|when|time/.test(s)) return "Air is usually cleaner in the afternoon; mornings and late evenings tend to be worse. Check the trend chart.";
  return `Right now ${city} has AQI ${a} (${c}). Ask me about masks, exercise, kids, asthma or ventilation.`;
}

async function send(t) {
  t = (t || $("q").value).trim();
  if (!t) return;
  $("q").value = "";
  say(t, "me");
  say(await askAI(t), "bot");
}

// ---------- Init ----------
$("country").onchange = async e => {
  reqId++;
  const c = e.target.value;
  if (!c) { fill($("state"), [], "Select state"); fill($("city"), [], "Select city"); return; }
  await loadStates(c);
};
$("state").onchange = async e => {
  reqId++;
  const s = e.target.value;
  if (!s) { fill($("city"), [], "Select city"); return; }
  await loadCities($("country").value, s);
};
$("city").onchange = onCityPicked;
$("sim").oninput = e => { aqi = +e.target.value; render(); };   // manual what-if slider
$("send").onclick = () => send();
$("q").onkeydown = e => { if (e.key === "Enter") send(); };
$("chips").innerHTML = ["Should I wear a mask?", "Can I go for a run?", "Is it safe for kids?", "Best time to go out?"].map(t => `<button class="chip">${t}</button>`).join("");
$("chips").onclick = e => { if (e.target.classList.contains("chip")) send(e.target.textContent); };

fill($("state"), [], "Select state");
fill($("city"), [], "Select city");

(async function init() {
  try {
    await loadCountries();
    // Default selection: India > Uttar Pradesh > Moradabad
    $("country").value = "India";
    await loadStates("India", "Uttar Pradesh");
    if ($("state").value === "Uttar Pradesh") {
      await loadCities("India", "Uttar Pradesh", "Moradabad");
      if ($("city").value === "Moradabad") await onCityPicked();
    }
  } catch (e) {
    console.error(e);
    setStatus("Could not load country list. Check your internet and refresh.");
  }
})();

say("Hi! I’m your air quality assistant. Pick a country, state and city, then ask me anything about the air.", "bot");
