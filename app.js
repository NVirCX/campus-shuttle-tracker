import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js";
import {
  getAuth, signOut, onAuthStateChanged, GoogleAuthProvider, signInWithPopup
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js";
import { getDatabase, ref, get, onValue, set, onDisconnect, remove } from "https://www.gstatic.com/firebasejs/10.12.5/firebase-database.js";

const $ = (selector) => document.querySelector(selector);
const authView = $("#auth-view");
const dashboard = $("#dashboard");
const authMessage = $("#auth-message");
const studentDomain = "@vitstudent.ac.in";
const staleAfterMs = 60_000;
const publishIntervalMs = 5_000;

let auth = null;
let database = null;
let currentUser = null;
let requestedRole = sessionStorage.getItem("loopRole") === "operator" ? "operator" : "student";
let currentRole = "student";
let map = null;
let mapLoadStarted = false;
let userMarker = null;
let busMarkers = new Map();
let busRecords = new Map();
let previousBusFixes = new Map();
let databaseUnsubscribe = null;
let databaseError = false;
let passengerWatchId = null;
let trackerWatchId = null;
let passengerPosition = null;
let lastPublishAt = 0;
let googleMapsDemoKey = "";
let googleRouteClass = null;
let routePolylines = [];
let roadRouteInfo = null;
let roadRouteError = null;
let lastRouteRequestAt = 0;
let lastRouteOrigin = null;
let lastRouteDestination = null;
let lastRouteBusId = null;
let routeRequestInFlight = false;
let routeRequestTimer = null;

function showMessage(text, type = "error") {
  authMessage.textContent = text;
  authMessage.className = `message ${type}`;
}

function clearMessage() {
  authMessage.textContent = "";
  authMessage.className = "message";
}

function validStudentEmail(email) {
  return email.trim().toLowerCase().endsWith(studentDomain);
}

function setRequestedRole(role) {
  requestedRole = role;
  sessionStorage.setItem("loopRole", role);
  $("#student-role").classList.toggle("selected", role === "student");
  $("#student-role").setAttribute("aria-checked", String(role === "student"));
  $("#operator-role").classList.toggle("selected", role === "operator");
  $("#operator-role").setAttribute("aria-checked", String(role === "operator"));
  $("#auth-subtitle").textContent = role === "operator"
    ? "Sign in with an operator account approved for this project."
    : "Sign in with your VIT student account.";
  clearMessage();
}

$("#student-role").addEventListener("click", () => setRequestedRole("student"));
$("#operator-role").addEventListener("click", () => setRequestedRole("operator"));

$("#google-sign-in").addEventListener("click", async () => {
  clearMessage();
  if (!auth) {
    showMessage("Firebase is not configured yet. Check config.js and enable Google sign-in in Firebase Console.");
    return;
  }
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ hd: "vitstudent.ac.in" });
  try {
    const result = await signInWithPopup(auth, provider);
    if (!validStudentEmail(result.user.email || "") || !result.user.emailVerified) {
      await signOut(auth);
      showMessage("Use a verified Google account ending in @vitstudent.ac.in to access Loop.");
    }
  } catch (error) {
    const friendly = {
      "auth/popup-closed-by-user": "The Google sign-in window was closed before sign-in finished.",
      "auth/popup-blocked": "Your browser blocked the sign-in window. Allow pop-ups and try again.",
      "auth/unauthorized-domain": "This website domain is not authorized in Firebase Authentication settings."
    };
    showMessage(friendly[error.code] || error.message || "Google sign-in could not be completed.");
  }
});

$("#account-button").addEventListener("click", async () => {
  await stopTrackerSharing();
  if (auth) await signOut(auth);
});

function showAuth() {
  authView.hidden = false;
  dashboard.hidden = true;
  $("#account-button").hidden = true;
  stopPassengerWatch();
  stopDatabaseListener();
}

function showDashboard(user) {
  authView.hidden = true;
  dashboard.hidden = false;
  $("#account-button").hidden = false;
  $("#account-button").title = `Sign out ${user?.email || ""}`;
  const isOperator = currentRole === "operator";
  $("#role-pill").textContent = isOperator ? "Bus operator" : "Student view";
  $("#map-heading").textContent = isOperator ? "Live bus location" : "Buses near you";
  $("#role-subtitle").textContent = isOperator
    ? "Share this phone’s live position while it is on a bus."
    : "Find the closest bus moving toward your location.";
  $("#tracker-panel").hidden = !isOperator;
  $("#operator-note").hidden = !isOperator;
  $("#student-location-note").hidden = isOperator;
  $("#arrival-panel").hidden = isOperator;
  $("#locate-button").hidden = isOperator;
  loadGoogleMap();
  startDatabaseListener();
}

async function loadConfiguration() {
  try {
    const config = await import("./config.js?v=20261205-google-demo-2");
    googleMapsDemoKey = config.googleMapsDemoKey || "";
    if (!config.firebaseConfig?.apiKey || config.firebaseConfig.apiKey.startsWith("YOUR_")) return;
    const firebase = initializeApp(config.firebaseConfig);
    auth = getAuth(firebase);
    const databaseUrl = config.firebaseConfig.databaseURL;
    if (databaseUrl && !databaseUrl.includes("PASTE_")) database = getDatabase(firebase, databaseUrl);
    onAuthStateChanged(auth, async (user) => {
      if (!user) {
        await stopTrackerSharing();
        currentUser = null;
        currentRole = "student";
        showAuth();
        return;
      }
      if (!validStudentEmail(user.email || "") || !user.emailVerified) {
        await signOut(auth);
        showAuth();
        showMessage("Use a verified Google account ending in @vitstudent.ac.in.");
        return;
      }
      currentUser = user;
      if (requestedRole === "operator") {
        if (!database) {
          await signOut(auth);
          showAuth();
          showMessage("Connect the Realtime Database before signing in as a bus operator.");
          return;
        }
        try {
          const operatorAccess = await get(ref(database, `operators/${user.uid}`));
          if (operatorAccess.val() !== true) {
            await signOut(auth);
            showAuth();
            showMessage("Operator access is not enabled for this account yet. Ask the project admin to add your Firebase UID under /operators.");
            return;
          }
        } catch (error) {
          console.error("Operator role check failed", error);
          await signOut(auth);
          showAuth();
          showMessage("Could not verify operator access. Check Realtime Database rules and connection.");
          return;
        }
        currentRole = "operator";
      } else {
        currentRole = "student";
      }
      showDashboard(user);
    });
  } catch (error) {
    console.error("App configuration could not be loaded", error);
    $("#map-status").textContent = "Firebase configuration could not be loaded";
  }
}

function setArrivalStatus(text, kind = "info") {
  const status = $("#arrival-status");
  status.textContent = text;
  status.dataset.kind = kind;
}

function setMapStatus(text, online = false) {
  $("#map-status").textContent = text;
  $("#map-status").parentElement.querySelector(".pulse").style.background = online ? "#44ad7d" : "#d1a45a";
}

function startDatabaseListener() {
  if (!currentUser || databaseUnsubscribe) return;
  if (!database) {
    setMapStatus("Realtime Database URL missing");
    setArrivalStatus("Create a Firebase Realtime Database, then add its databaseURL to config.js.");
    return;
  }
  databaseError = false;
  setMapStatus("Connecting to live bus locations");
  setArrivalStatus("Tap the location button to find buses approaching you.");
  databaseUnsubscribe = onValue(ref(database, "buses"), (snapshot) => {
    databaseError = false;
    const rawBuses = snapshot.val() || {};
    const nextRecords = new Map();
    for (const [id, raw] of Object.entries(rawBuses)) {
      const bus = normalizeBus(id, raw);
      if (!bus) continue;
      const previous = busRecords.get(id);
      const priorFix = previousBusFixes.get(id);
      if (previous && bus.timestamp > previous.timestamp) {
        const elapsed = (bus.timestamp - previous.timestamp) / 1000;
        const displacement = distanceMeters(previous, bus);
        if (elapsed > 0 && elapsed < 120) {
          const movementSpeedKph = displacement / elapsed * 3.6;
          const movementHeading = displacement > 3 ? bearingDegrees(previous, bus) : priorFix?.heading ?? null;
          previousBusFixes.set(id, { heading: movementHeading, speedKph: movementSpeedKph });
        }
      } else if (priorFix) {
        previousBusFixes.set(id, priorFix);
      }
      nextRecords.set(id, bus);
    }
    busRecords = nextRecords;
    for (const id of [...previousBusFixes.keys()]) if (!busRecords.has(id)) previousBusFixes.delete(id);
    setMapStatus(busRecords.size ? `${busRecords.size} live bus${busRecords.size === 1 ? "" : "es"} on the map` : "Listening for live bus GPS", busRecords.size > 0);
    renderLiveState();
  }, (error) => {
    databaseError = true;
    console.error("Realtime bus feed error", error);
    setMapStatus("Cannot read live bus locations");
    setArrivalStatus("Database read failed. Check the Realtime Database rules and databaseURL.", "error");
  });
}

function stopDatabaseListener() {
  if (databaseUnsubscribe) databaseUnsubscribe();
  databaseUnsubscribe = null;
  databaseError = false;
  busRecords.clear();
  previousBusFixes.clear();
  renderLiveState();
}

function normalizeBus(id, raw) {
  if (!raw || typeof raw !== "object") return null;
  const lat = Number(raw.lat ?? raw.latitude);
  const lng = Number(raw.lng ?? raw.lon ?? raw.longitude);
  const timestamp = normalizeTimestamp(raw.timestamp);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !timestamp) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180 || Date.now() - timestamp > staleAfterMs || timestamp > Date.now() + 60_000) return null;
  return {
    id,
    label: typeof raw.label === "string" && raw.label.trim() ? raw.label.trim().slice(0, 24) : `Bus ${id.slice(0, 6)}`,
    lat, lng, timestamp,
    heading: optionalNumber(raw.heading),
    speedKph: optionalNumber(raw.speedKph) === null ? null : Math.max(0, optionalNumber(raw.speedKph)),
    accuracy: optionalNumber(raw.accuracyMeters)
  };
}

function optionalNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function normalizeTimestamp(value) {
  if (typeof value === "string" && !/^\d+(\.\d+)?$/.test(value)) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return 0;
  return numeric < 1e12 ? numeric * 1000 : numeric;
}

function startPassengerWatch() {
  if (!navigator.geolocation) {
    setArrivalStatus("This browser does not provide phone location. Try a current mobile browser.", "error");
    return;
  }
  if (passengerWatchId !== null) {
    stopPassengerWatch();
    return;
  }
  $("#locate-button").classList.add("active");
  setArrivalStatus("Getting your location…");
  passengerWatchId = navigator.geolocation.watchPosition((position) => {
    passengerPosition = {
      lat: position.coords.latitude,
      lng: position.coords.longitude,
      accuracy: position.coords.accuracy
    };
    if (map?.setCenter) map.setCenter({ lat: passengerPosition.lat, lng: passengerPosition.lng });
    renderLiveState();
  }, (error) => {
    const text = error.code === 1 ? "Allow location access in your browser to find the closest approaching bus." : "Could not get your location. Check GPS and try again.";
    setArrivalStatus(text, "error");
    stopPassengerWatch();
  }, { enableHighAccuracy: true, maximumAge: 3000, timeout: 20000 });
}

function stopPassengerWatch() {
  if (passengerWatchId !== null) navigator.geolocation?.clearWatch(passengerWatchId);
  passengerWatchId = null;
  passengerPosition = null;
  $("#locate-button").classList.remove("active");
  renderLiveState();
}

$("#locate-button").addEventListener("click", startPassengerWatch);

$("#sharing-toggle").addEventListener("change", (event) => {
  if (event.currentTarget.checked) startTrackerSharing();
  else stopTrackerSharing();
});

async function startTrackerSharing() {
  if (!currentUser || currentRole !== "operator" || !database) {
    $("#sharing-toggle").checked = false;
    $("#tracker-status").textContent = "Only an approved bus operator account with a connected Realtime Database can share location.";
    return;
  }
  if (!navigator.geolocation) {
    $("#sharing-toggle").checked = false;
    $("#tracker-status").textContent = "This browser does not support GPS location sharing.";
    return;
  }
  if (trackerWatchId !== null) return;
  const label = $("#bus-label").value.trim() || "Bus";
  $("#bus-label").value = label;
  $("#tracker-status").textContent = "Waiting for this phone’s GPS permission…";
  const busRef = ref(database, `buses/${currentUser.uid}`);
  try {
    await onDisconnect(busRef).remove();
  } catch (error) {
    console.error("Could not register tracker cleanup", error);
    $("#sharing-toggle").checked = false;
    $("#tracker-status").textContent = "Could not prepare automatic cleanup. Check your database rules.";
    return;
  }
  trackerWatchId = navigator.geolocation.watchPosition(async (position) => {
    const now = Date.now();
    if (now - lastPublishAt < publishIntervalMs) return;
    lastPublishAt = now;
    const record = {
      label,
      lat: position.coords.latitude,
      lng: position.coords.longitude,
      heading: Number.isFinite(position.coords.heading) ? position.coords.heading : null,
      speedKph: Number.isFinite(position.coords.speed) ? Math.max(0, position.coords.speed * 3.6) : null,
      accuracyMeters: Number.isFinite(position.coords.accuracy) ? position.coords.accuracy : null,
      timestamp: now
    };
    try {
      await set(busRef, record);
      $("#tracker-status").textContent = `Sharing real GPS as ${label}. Keep this page open; phone GPS accuracy is about ±${Math.round(record.accuracyMeters || 0)} m.`;
    } catch (error) {
      console.error("Could not publish phone location", error);
      $("#sharing-toggle").checked = false;
      await stopTrackerSharing(false);
      $("#tracker-status").textContent = "Location write was denied. Check the Realtime Database URL and security rules.";
    }
  }, (error) => {
    $("#sharing-toggle").checked = false;
    $("#tracker-status").textContent = error.code === 1
      ? "Allow location access for this site, then tap Start again."
      : "Could not read this phone’s GPS. Check location settings and try again.";
    stopTrackerSharing(false);
  }, { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
  $("#tracker-status").textContent = "Waiting for the first GPS fix…";
}

async function stopTrackerSharing(updateUI = true) {
  if (trackerWatchId !== null) navigator.geolocation?.clearWatch(trackerWatchId);
  trackerWatchId = null;
  lastPublishAt = 0;
  if (currentUser && database) {
    try { await remove(ref(database, `buses/${currentUser.uid}`)); } catch { /* onDisconnect remains as a fallback */ }
  }
  if (updateUI) {
    $("#sharing-toggle").checked = false;
    $("#tracker-status").textContent = "Location sharing is off.";
  }
}

function loadGoogleMap() {
  if (!googleMapsDemoKey || googleMapsDemoKey.startsWith("YOUR_") || googleMapsDemoKey.startsWith("PASTE_")) {
    $("#map-placeholder").hidden = false;
    setMapStatus("Add a Google Maps Demo Key to load the map");
    $("#map-placeholder").querySelector("b").textContent = "Google Maps will appear here";
    $("#map-placeholder").querySelector("span:last-child").textContent = "Add your Google Maps Demo Key in config.js to enable the map and road routes.";
    return;
  }
  if (map || mapLoadStarted) return;
  mapLoadStarted = true;
  const script = document.createElement("script");
  const callbackName = `__loopMapsReady_${Date.now()}`;
  const initializeMap = async () => {
    try {
      const [{ Map }, { Route }] = await Promise.all([
        window.google.maps.importLibrary("maps"),
        window.google.maps.importLibrary("routes")
      ]);
      googleRouteClass = Route;
      map = new Map(document.getElementById("map"), {
        center: { lat: 12.9716, lng: 79.1596 },
        zoom: 16,
        mapId: "DEMO_MAP_ID",
        fullscreenControl: true,
        mapTypeControl: false
      });
      $("#map-placeholder").hidden = true;
      renderLiveState();
    } catch (error) {
      console.error("Google Maps initialization error", error);
      setMapStatus("Google Maps could not be initialized");
      $("#map-placeholder").hidden = false;
      $("#map-placeholder").querySelector("b").textContent = "Google Maps could not be initialized";
      $("#map-placeholder").querySelector("span:last-child").textContent = "Check the browser console for the Maps API error.";
      mapLoadStarted = false;
    } finally {
      delete window[callbackName];
    }
  };
  window[callbackName] = initializeMap;
  const params = new URLSearchParams({
    key: googleMapsDemoKey,
    v: "weekly",
    loading: "async",
    callback: callbackName
  });
  script.src = `https://maps.googleapis.com/maps/api/js?${params.toString()}`;
  script.async = true;
  script.onerror = () => {
    delete window[callbackName];
    mapLoadStarted = false;
    setMapStatus("Google Maps key could not be loaded");
    $("#map-placeholder").hidden = false;
    $("#map-placeholder").querySelector("b").textContent = "Google Maps key could not be loaded";
    $("#map-placeholder").querySelector("span:last-child").textContent = "Check that this browser allows maps.googleapis.com and that the key is enabled.";
  };
  document.head.append(script);
}

function renderLiveState() {
  renderMarkers();
  renderArrival();
  scheduleRoadRoute();
}

function makeMapPinIcon(color, kind) {
  const pinPath = "M24 2C12 2 3 11 3 23c0 15 21 33 21 33s21-18 21-33C45 11 36 2 24 2Z";
  const centerGlyph = kind === "bus"
    ? '<rect x="15" y="13" width="18" height="19" rx="4" fill="#fff"/><path d="M18 17h12v7H18z" fill="' + color + '"/><circle cx="19" cy="30" r="2" fill="#123b31"/><circle cx="29" cy="30" r="2" fill="#123b31"/>'
    : `<circle cx="24" cy="22" r="11" fill="#fff"/><circle cx="24" cy="22" r="5" fill="${color}"/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="58" viewBox="0 0 48 58"><path d="${pinPath}" fill="#123b31"/><path d="${pinPath}" fill="${color}" stroke="#fff" stroke-width="3"/>${centerGlyph}</svg>`;
  return {
    url: `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`,
    scaledSize: new window.google.maps.Size(42, 52),
    anchor: new window.google.maps.Point(21, 51)
  };
}

function renderMarkers() {
  if (!map || !window.google?.maps) return;
  const now = Date.now();
  const visibleBuses = new Map([...busRecords].filter(([, bus]) => now - bus.timestamp <= staleAfterMs));
  for (const [id, marker] of busMarkers) {
    if (!visibleBuses.has(id)) {
      marker.setMap(null);
      busMarkers.delete(id);
    }
  }
  for (const [id, bus] of visibleBuses) {
    const position = { lat: bus.lat, lng: bus.lng };
    if (!busMarkers.has(id)) {
      const marker = new window.google.maps.Marker({
        map,
        position,
        title: `${bus.label} · live phone GPS`,
        icon: makeMapPinIcon("#16845a", "bus"),
        zIndex: 100
      });
      busMarkers.set(id, marker);
    } else {
      busMarkers.get(id).setPosition(position);
    }
  }
  if (passengerPosition) {
    if (!userMarker) {
      userMarker = new window.google.maps.Marker({
        map,
        position: passengerPosition,
        title: "Your phone",
        icon: makeMapPinIcon("#e47a16", "student"),
        zIndex: 1000
      });
    } else userMarker.setPosition(passengerPosition);
  } else if (userMarker) {
    userMarker.setMap(null);
    userMarker = null;
  }
}

function chooseRouteBus(liveBuses) {
  const approaching = liveBuses.map(bus => ({ bus, estimate: estimateApproach(bus) })).filter(item => item.estimate);
  if (approaching.length) return approaching.sort((a, b) => a.estimate.distanceMeters - b.estimate.distanceMeters)[0].bus;
  return [...liveBuses].sort((a, b) => distanceMeters(a, passengerPosition) - distanceMeters(b, passengerPosition))[0] || null;
}

function scheduleRoadRoute() {
  if (!map || !googleRouteClass || !passengerPosition) return;
  const liveBuses = [...busRecords.values()].filter(bus => Date.now() - bus.timestamp <= staleAfterMs);
  const bus = liveBuses.length ? chooseRouteBus(liveBuses) : null;
  if (!bus) {
    clearRoadRoute();
    return;
  }

  const now = Date.now();
  if (routeRequestInFlight || now - lastRouteRequestAt < 120_000) return;
  const movedEnough = !lastRouteOrigin || distanceMeters(lastRouteOrigin, bus) >= 250 || distanceMeters(lastRouteDestination, passengerPosition) >= 250;
  const busChanged = lastRouteBusId !== bus.id;
  if (lastRouteRequestAt && !movedEnough && !busChanged) return;

  window.clearTimeout(routeRequestTimer);
  routeRequestTimer = window.setTimeout(() => requestRoadRoute(bus), 500);
}

async function requestRoadRoute(bus) {
  if (routeRequestInFlight || !passengerPosition || !googleRouteClass || !map) return;
  routeRequestInFlight = true;
  lastRouteRequestAt = Date.now();
  lastRouteOrigin = { lat: bus.lat, lng: bus.lng };
  lastRouteDestination = { lat: passengerPosition.lat, lng: passengerPosition.lng };
  lastRouteBusId = bus.id;
  try {
    const { routes } = await googleRouteClass.computeRoutes({
      origin: lastRouteOrigin,
      destination: lastRouteDestination,
      travelMode: "DRIVING",
      routingPreference: "TRAFFIC_UNAWARE",
      fields: ["path", "durationMillis", "distanceMeters"]
    });
    if (!passengerPosition || currentRole !== "student") return;
    const route = routes?.[0];
    if (!route?.path?.length) throw new Error("No road route was returned");
    routePolylines.forEach(polyline => polyline.setMap(null));
    routePolylines = route.createPolylines();
    routePolylines.forEach(polyline => {
      polyline.setOptions({ strokeColor: "#16845a", strokeOpacity: 0.9, strokeWeight: 5, zIndex: 2 });
      polyline.setMap(map);
    });
    roadRouteInfo = {
      busId: bus.id,
      label: bus.label,
      distanceMeters: route.distanceMeters || 0,
      etaMinutes: Math.max(1, Math.round((route.durationMillis || 0) / 60_000)),
      updatedAt: Date.now()
    };
    roadRouteError = null;
  } catch (error) {
    console.error("Google road route request failed", error);
    roadRouteError = { busId: bus.id, at: Date.now() };
  } finally {
    routeRequestInFlight = false;
    renderArrival();
  }
}

function clearRoadRoute() {
  routePolylines.forEach(polyline => polyline.setMap(null));
  routePolylines = [];
  roadRouteInfo = null;
  roadRouteError = null;
}

function renderArrival() {
  const list = $("#route-list");
  list.innerHTML = "";
  if (!passengerPosition) {
    clearRoadRoute();
    setArrivalStatus("Tap the map pin button to share your location and see buses approaching you.");
    return;
  }
  const now = Date.now();
  const live = [...busRecords.values()].filter(bus => now - bus.timestamp <= staleAfterMs);
  if (!live.length) {
    clearRoadRoute();
    setArrivalStatus("No bus phones are sharing a recent location yet.");
    return;
  }
  const closest = chooseRouteBus(live);
  const routeMatchesBus = roadRouteInfo?.busId === closest?.id;
  if (routeMatchesBus) {
    setArrivalStatus(`${closest.label} is about ${roadRouteInfo.etaMinutes} min away by road (${formatDistance(roadRouteInfo.distanceMeters)}).`, "success");
  } else if (roadRouteError?.busId === closest?.id && now - roadRouteError.at < 120_000) {
    setArrivalStatus("Could not get a road route. Check the Demo Key and its daily limit.", "error");
  } else {
    setArrivalStatus(`Getting a road route for ${closest?.label || "the closest bus"}…`);
  }
  list.innerHTML = live
    .sort((a, b) => distanceMeters(a, passengerPosition) - distanceMeters(b, passengerPosition))
    .map(bus => `
      <div class="route-item ${bus.id === closest?.id ? "route-item-primary" : ""}">
        <span class="route-icon">↗</span>
        <span class="route-info"><b>${escapeHtml(bus.label)}${bus.id === closest?.id ? " · Closest" : ""}</b><span>Live GPS · ${relativeTime(now - bus.timestamp)}</span></span>
        <span class="route-time">${bus.id === closest?.id && routeMatchesBus ? `${roadRouteInfo.etaMinutes} min` : "On map"}<small>${bus.id === closest?.id && routeMatchesBus ? "by road" : "live"}</small></span>
      </div>`).join("");
}

function estimateApproach(bus) {
  if (!passengerPosition) return null;
  const motion = previousBusFixes.get(bus.id) || {};
  const heading = bus.heading ?? motion.heading;
  const speedKph = bus.speedKph !== null && bus.speedKph > 1 ? bus.speedKph : (motion.speedKph ?? bus.speedKph);
  if (!Number.isFinite(heading) || !Number.isFinite(speedKph) || speedKph < 1) return null;
  const targetBearing = bearingDegrees(bus, passengerPosition);
  const difference = Math.abs(((heading - targetBearing + 540) % 360) - 180);
  if (difference > 65) return null;
  const closingSpeedMps = speedKph / 3.6 * Math.cos(difference * Math.PI / 180);
  if (closingSpeedMps < 0.5) return null;
  const distance = distanceMeters(bus, passengerPosition);
  const minutes = Math.max(1, Math.round(distance / closingSpeedMps / 60));
  return { bus, distanceMeters: distance, etaMinutes: minutes };
}

function distanceMeters(a, b) {
  const radians = (degrees) => degrees * Math.PI / 180;
  const dLat = radians(b.lat - a.lat);
  const dLng = radians(b.lng - a.lng);
  const lat1 = radians(a.lat);
  const lat2 = radians(b.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function bearingDegrees(from, to) {
  const radians = (degrees) => degrees * Math.PI / 180;
  const degrees = (angle) => (angle * 180 / Math.PI + 360) % 360;
  const lat1 = radians(from.lat);
  const lat2 = radians(to.lat);
  const deltaLng = radians(to.lng - from.lng);
  const y = Math.sin(deltaLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(deltaLng);
  return degrees(Math.atan2(y, x));
}

function formatDistance(meters) {
  return meters < 1000 ? `${Math.round(meters)} m` : `${(meters / 1000).toFixed(1)} km`;
}

function relativeTime(milliseconds) {
  const seconds = Math.max(0, Math.round(milliseconds / 1000));
  return seconds < 60 ? `${seconds}s ago` : `${Math.floor(seconds / 60)}m ago`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

setRequestedRole(requestedRole);
await loadConfiguration();
window.setInterval(() => {
  if (!currentUser || databaseError) return;
  const liveCount = [...busRecords.values()].filter(bus => Date.now() - bus.timestamp <= staleAfterMs).length;
  setMapStatus(liveCount ? `${liveCount} live bus${liveCount === 1 ? "" : "es"} on the map` : "Listening for live bus GPS", liveCount > 0);
  renderLiveState();
}, 5000);
