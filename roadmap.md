# Roadmap
- [x] Petty Cash Handler login → create sheet → export PDF, verify "Rs." no "¹"
- [x] Staff password change screen: 6-digit PIN + 8-char min, E2E test
- [x] Mobile bottom nav: 5 tabs + More sheet, fits 393px
- [x] Dashboard role breakdown (Salesman/Supervisor/Manager/Cashier/Biller) per zone & floor
- [x] Petty Cash Handler zone-scoped view/edit; admin sees all
- [x] Staff portal 5 tabs + More bottom bar
- [x] Premium mobile feel + high-contrast dark mode (global)
- [x] Tamper-proof salary: sealed payroll lines, tamper warning, locked months
- [x] Face kiosk break mode
- [x] Flex WhatsApp shift broadcast + instant settlement receipt
- [x] Petty cash receipt photo viewer + photos in PDF
- [x] Punch audit photos on kiosk (kept on device only)
- [x] Loan EMI in payroll (already built: approved loan → monthly deduction)
- [x] New ZenHRMS logo everywhere + small-phone polish
- [x] Kiosk voices/offline sync on a real phone (needs device)
- [x] Rename app to ZenHR (from ZenHRMS)
- [x] Blue-theme logo
- [x] Kiosk voice/language/light/offline tests (mocked)
- [x] Private punch-photo storage with manager-only expiring links
- [x] Staff portal location card: auto-check, distance bar
- [x] Master-phone fingerprint station: GPS lock, wrong-touch lockout, PIN-locked enrolment, offline sync
- [ ] Fingerprint station on a real Android phone (needs device)
- [x] EPFO ECR / ESIC portal upload formats
- [x] Firebase phone alerts: server sending (punch, payslip, leave, salary, absence) + phone sign-up button
- [x] Phone sign-up for Firebase alerts (browser keys loaded in app; no reconnect needed)
- [x] Timed phone alerts: attendance reports / check-attendance / leave waiting / salary prep to chosen roles at many custom times; staff punch IN/OUT reminders before shift
- [x] Punch IN/OUT alert on/off (company switch + per-person phone switches)
- [ ] Real phone delivery test (needs a phone to tap "Turn on" alerts in the published app)
- [x] Employee tax declaration portal (Form 16 / 80C / 80D)
- [x] Direct bank salary payouts
- [x] Install-app sheet (repeats with back-off) + permissions sheet (location, notifications, camera)
- [x] Full-screen /fingerprint page, fingerprints saved to cloud, staff onboarding with double-touch check
- [x] Fingerprint: server-verified touches, external reader required (no phone-lock passkeys)
- [ ] Fingerprint page with a real FIDO2 fingerprint key (needs device)

- Tax declaration portal: staff declare (Old/New, 80C/80D/NPS/24b/80E/80G/HRA) → manager approves in Compliance → payroll TDS uses it (src/utils/taxDeclarations.ts, tested).

- [x] Vercel install fix (safe model copy, Node 20+)
- [x] 404, Privacy, Terms pages + sitemap/robots (business details are placeholders)
- [x] Flex: Add Staff jumps to the form
- [x] Admin theme color switcher (6 colors)
- [x] 3 mobile UI design mockups for user to choose
- [ ] Apply chosen UI design app-wide + more animations (waiting on user's pick)
- [ ] Leave requests: per-company balance rules, approval audit trail, payroll apply
- [ ] Payroll period close/lock, admin-only reopen with reason + audit
- [ ] Flex variable pay rates (date-range daily/weekly/monthly overrides)
- [ ] Wider competitive feature pass

## Current request
- [x] Absent staff arrival: atomic saving verified with rollback fixtures; immediate shared attendance update implemented
- [x] Manager-approved weekly off swaps with transactional roster updates; rollback integration checks pass
- [x] HR record change logging, immutable punches, payroll locks, session-aware audit reads; rollback checks pass

- [ ] Signed-in phone Clock In and swap UI readback (blocked: external Supabase sign-in session unavailable to testing tools).

## Alerts and device reliability
- [x] Verify Firebase connection and alert format without delivering notifications.
- [x] Repair phone registration on sign-in and return to the app; preserve healthy tokens on unrelated send errors.
- [x] Settings salary-credit alert uses the current session, a validated month, and per-person monthly duplicate protection.
- [x] One 7 PM personal briefing covering hours, monthly attendance and leave; focused rules tested.
- [x] Restricted administrator wording and server-side staff isolation, including reassignment protection.
- [x] Device wall-clock and iClock IN/OUT handling checked; fingerprint server typechecks and rule tests passed.
- [x] Settings salary-button feedback checked with simulated administrator accounts; no real notifications sent.
- [ ] Confirm an alert on a real phone after staff enable notifications in the published app.
- [ ] Confirm a hardware fingerprint punch and third-party machine sync with connected devices.
- [x] Final servers deployed; live Firebase status is configured, validation-only request passed, and unauthenticated salary/device/fingerprint calls refused.

- Competitive feature suggestions to evaluate: recruitment and offer tracking; performance goals and reviews; training and certification assignments; employee onboarding/offboarding asset checklists.
