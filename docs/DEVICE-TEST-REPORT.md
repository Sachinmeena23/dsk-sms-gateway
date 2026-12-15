# Real-device SMS test report

**Result: NOT RUN — no physical Android phone, active SIM, carrier account, or installed APK was available during repository implementation.**

No claim is made that an SMS was sent, carrier-submitted, or delivered. A successful source build, dashboard preview, Worker unit test, or API response cannot substitute for this test.

## Owner test procedure

Record device model, Android version, carrier, SIM slot, build/version, date/time, and Cloudflare deployment before testing. Use only a destination you own or have explicit permission to message.

1. Install the generated APK and pair through a one-use owner-console code.
2. Verify destination allowlist and API key quota in the owner console.
3. Test missing `SEND_SMS` permission, then grant it; verify the UI reports the actual permission state.
4. Use **Send Test SMS** to an allowlisted controlled number. Record Android send-result callback, recipient receipt, and any carrier charge. The app must not say submitted until Android's sent callback returns success.
5. Enable the gateway with explicit owner confirmation and verify visible foreground notification.
6. Submit one API message with a new idempotency key. Verify it moves `queued` → `processing` → `submitted` only after successful Android send-result callback.
7. Verify `delivered` appears only if a positive Android/carrier delivery report is received; otherwise it must remain `submitted`.
8. Test airplane mode/no service, disabled SIM, invalid/rejected destination, denied/restricted Android SMS permission, and low-balance/carrier rejection where detectable. Record the actual platform error; unavailable carrier error detail must remain unknown, not be fabricated.
9. Repeat the same HTTP request with its idempotency key and verify only one message is queued. Confirm a second new request beyond each configured quota/rate returns `429`.
10. Turn the gateway off and verify polling stops. Reboot only during a controlled test; verify recovery occurs only when previously enabled and Android permits it.

## Result record

| Field | Record |
|---|---|
| Device model / Android version | Not run |
| Carrier / SIM slot | Not run |
| App build / date | Not run |
| Android SMS permission result | Not run |
| Android sent callback | Not run |
| Recipient received SMS | Not run |
| Delivery report received (if supported) | Not run |
| Failure/no-service behavior | Not run |
| Duplicate/quota/rate tests | Not run |
| Owner verdict | Not verified |
