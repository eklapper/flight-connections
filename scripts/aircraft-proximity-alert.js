#!/usr/bin/env node
/**
 * Aircraft proximity text alert.
 *
 * Checks the live position of a set of tail numbers (N-numbers) against a
 * home location and sends a text (via a carrier email-to-SMS gateway, or
 * any SMTP-reachable address) when one of them comes within a configured
 * radius.
 *
 * Meant to be run on a schedule (cron, a systemd timer, a scheduled Claude
 * Code Routine, etc.) — see README.md for setup. Each run is a single
 * check-and-exit; it does not run its own internal loop.
 *
 * Data sources:
 *  - Aircraft positions: airplanes.live public API (no key required).
 *      https://api.airplanes.live/v2/reg/{N-NUMBER}
 *  - Geocoding the home address: OpenStreetMap Nominatim (no key required),
 *    result cached to disk after the first successful lookup so we don't
 *    hit it repeatedly.
 */

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const fetch = require('node-fetch');
const nodemailer = require('nodemailer');

const DATA_DIR = path.join(__dirname, '..', 'data');
const HOME_CACHE_FILE = path.join(DATA_DIR, 'home-location.json');
const STATE_FILE = path.join(DATA_DIR, 'proximity-state.json');

const TARGET_TAIL_NUMBERS = (process.env.TARGET_TAIL_NUMBERS || 'N735AT,N803AW,N9010R')
  .split(',')
  .map((s) => s.trim().toUpperCase())
  .filter(Boolean);

const RADIUS_MILES = Number(process.env.RADIUS_MILES || 5);
const HOME_ADDRESS = process.env.HOME_ADDRESS || '709 Summit Rdg, Lewisville, TX';
const ALERT_COOLDOWN_MINUTES = Number(process.env.ALERT_COOLDOWN_MINUTES || 60);

const ALERT_TO_EMAIL = process.env.ALERT_TO_EMAIL; // e.g. 9149808735@vtext.com
const SMTP_HOST = process.env.SMTP_HOST;
const SMTP_PORT = Number(process.env.SMTP_PORT || 587);
const SMTP_SECURE = process.env.SMTP_SECURE === 'true';
const SMTP_USER = process.env.SMTP_USER;
const SMTP_PASS = process.env.SMTP_PASS;
const SMTP_FROM = process.env.SMTP_FROM || SMTP_USER;

function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, data) {
  ensureDataDir();
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

// Haversine distance in miles.
function distanceMiles(lat1, lon1, lat2, lon2) {
  const R = 3958.8; // earth radius in miles
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

async function getHomeLocation() {
  // Explicit coordinates always win — most reliable, avoids depending on
  // a geocoding service being reachable/rate-limited at run time.
  if (process.env.HOME_LAT && process.env.HOME_LON) {
    return { lat: Number(process.env.HOME_LAT), lon: Number(process.env.HOME_LON) };
  }

  const cached = readJson(HOME_CACHE_FILE, null);
  if (cached && cached.address === HOME_ADDRESS) {
    return { lat: cached.lat, lon: cached.lon };
  }

  log(`Geocoding home address via Nominatim: ${HOME_ADDRESS}`);
  const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(
    HOME_ADDRESS
  )}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'flight-connections-proximity-alert/1.0 (personal use)' },
  });
  if (!res.ok) throw new Error(`Nominatim geocoding failed: HTTP ${res.status}`);
  const results = await res.json();
  if (!results.length) throw new Error(`Nominatim found no match for "${HOME_ADDRESS}"`);

  const { lat, lon } = results[0];
  const location = { lat: Number(lat), lon: Number(lon) };
  writeJson(HOME_CACHE_FILE, { address: HOME_ADDRESS, ...location, cachedAt: new Date().toISOString() });
  log(`Resolved home address to ${location.lat}, ${location.lon} (cached for future runs)`);
  return location;
}

// Looks up the current broadcast position for one tail number.
// Returns null if the aircraft isn't currently transmitting ADS-B (e.g. on
// the ground with transponder off, or out of receiver range).
async function getAircraftPosition(tailNumber) {
  const url = `https://api.airplanes.live/v2/reg/${encodeURIComponent(tailNumber)}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'flight-connections-proximity-alert/1.0 (personal use)' },
  });
  if (!res.ok) throw new Error(`airplanes.live lookup failed for ${tailNumber}: HTTP ${res.status}`);
  const data = await res.json();
  const ac = (data.ac || [])[0];
  if (!ac || typeof ac.lat !== 'number' || typeof ac.lon !== 'number') return null;
  return {
    lat: ac.lat,
    lon: ac.lon,
    altitudeFt: ac.alt_baro,
    groundSpeedKt: ac.gs,
    trackDeg: ac.track,
    flight: (ac.flight || '').trim(),
    type: ac.t,
  };
}

async function sendTextAlert(message) {
  if (!ALERT_TO_EMAIL) {
    log('ALERT_TO_EMAIL is not set — skipping send. Message would have been:', message);
    return;
  }
  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS) {
    throw new Error('SMTP_HOST, SMTP_USER, and SMTP_PASS must be set to send alerts');
  }

  const transporter = nodemailer.createTransport({
    host: SMTP_HOST,
    port: SMTP_PORT,
    secure: SMTP_SECURE,
    auth: { user: SMTP_USER, pass: SMTP_PASS },
  });

  await transporter.sendMail({
    from: SMTP_FROM,
    to: ALERT_TO_EMAIL,
    subject: '', // most carrier gateways ignore/prepend the subject; keep body short instead
    text: message,
  });
  log(`Sent alert to ${ALERT_TO_EMAIL}: ${message}`);
}

async function main() {
  if (!TARGET_TAIL_NUMBERS.length) {
    log('No TARGET_TAIL_NUMBERS configured, nothing to do.');
    return;
  }

  const home = await getHomeLocation();
  const state = readJson(STATE_FILE, {});
  const now = Date.now();

  for (const tail of TARGET_TAIL_NUMBERS) {
    try {
      const pos = await getAircraftPosition(tail);
      const prev = state[tail] || { inside: false, lastAlertAt: 0 };

      if (!pos) {
        log(`${tail}: no current position (not broadcasting / out of range)`);
        state[tail] = { ...prev, inside: false };
        continue;
      }

      const miles = distanceMiles(home.lat, home.lon, pos.lat, pos.lon);
      const withinRadius = miles <= RADIUS_MILES;
      log(
        `${tail}: ${miles.toFixed(1)} mi from home` +
          (pos.flight ? ` (flight ${pos.flight})` : '') +
          (typeof pos.altitudeFt === 'number' ? `, ${pos.altitudeFt} ft` : '')
      );

      if (withinRadius) {
        const cooldownElapsedMs = now - prev.lastAlertAt;
        const cooldownOk = cooldownElapsedMs >= ALERT_COOLDOWN_MINUTES * 60 * 1000;
        // Alert on entering the radius, or again after the cooldown window
        // if it's still hanging around, so a parked/circling aircraft
        // doesn't get texted every single run.
        if (!prev.inside || cooldownOk) {
          const message =
            `${tail}${pos.type ? ` (${pos.type})` : ''} is ${miles.toFixed(
              1
            )} mi from home` + (typeof pos.altitudeFt === 'number' ? `, ${pos.altitudeFt} ft` : '');
          await sendTextAlert(message);
          state[tail] = { inside: true, lastAlertAt: now };
        } else {
          state[tail] = { inside: true, lastAlertAt: prev.lastAlertAt };
        }
      } else {
        state[tail] = { inside: false, lastAlertAt: prev.lastAlertAt };
      }
    } catch (err) {
      log(`${tail}: error checking position — ${err.message}`);
    }
  }

  writeJson(STATE_FILE, state);
}

main().catch((err) => {
  console.error('Fatal error in aircraft-proximity-alert:', err);
  process.exitCode = 1;
});
