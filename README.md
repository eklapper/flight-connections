# flight-connections

## Web app

A small Express app for looking up flights between two airports via the
[AviationStack](https://aviationstack.com/) API.

```bash
npm install
cp .env.example .env   # add your AVIATIONSTACK_API_KEY
npm start               # http://localhost:3000
```

## Aircraft proximity text alert

`scripts/aircraft-proximity-alert.js` checks the live position of a set of
tail numbers (N-numbers) and sends you a text when one comes within a
configured radius of a home location. It's a single check-and-exit script —
run it on a schedule (cron, a systemd timer, a scheduled task, etc.), it
does not loop on its own.

**Data sources** (both free, no API key required):
- Aircraft positions: [airplanes.live](https://airplanes.live/) public API
- Geocoding the home address: OpenStreetMap Nominatim (result is cached to
  `data/home-location.json` after the first run, or skip it entirely by
  setting `HOME_LAT`/`HOME_LON` directly)

**Sending the text**: the script emails `ALERT_TO_EMAIL` over SMTP. Point
that at your phone's carrier email-to-SMS gateway (e.g.
`9149808735@vtext.com` for Verizon) and it arrives as a text — no paid SMS
provider required.

### Setup

1. `npm install` (adds `nodemailer`)
2. `cp .env.example .env` and fill in:
   - `TARGET_TAIL_NUMBERS` — comma-separated N-numbers to watch
   - `RADIUS_MILES` — alert radius
   - `HOME_ADDRESS` (or `HOME_LAT`/`HOME_LON` directly)
   - `ALERT_TO_EMAIL` — your number @ your carrier's SMS gateway
   - `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` — an account to
     send the email from (e.g. Gmail SMTP with an
     [App Password](https://myaccount.google.com/apppasswords))
3. Run it once by hand to confirm it works: `npm run check-proximity`
4. Schedule it to run periodically, e.g. every 5 minutes with cron:
   ```cron
   */5 * * * * cd /path/to/flight-connections && /usr/bin/node scripts/aircraft-proximity-alert.js >> /var/log/aircraft-proximity.log 2>&1
   ```

Each aircraft is only re-alerted once per `ALERT_COOLDOWN_MINUTES` (default
60) while it stays inside the radius, so a parked or circling plane won't
text you on every run — you'll get one alert when it enters, then at most
one more per cooldown window until it leaves.

### Running this from a network-restricted environment

This script needs outbound access to `api.airplanes.live`,
`nominatim.openstreetmap.org` (skip this one if you set `HOME_LAT`/`HOME_LON`),
and your SMTP host. If you're running it inside a sandboxed Claude Code
environment with a restricted egress allowlist, those domains need to be
added to the environment's network policy before it will work — otherwise
run it on a normal machine (your own server, a Raspberry Pi, a VPS, etc.)
with real internet access and a cron job as shown above.
