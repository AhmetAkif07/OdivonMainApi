# Hair: online booking deposit (kapora)

Services can carry a `depositAmount`. An online booking with a deposit starts as `pending`.

1. The salon saves its own iyzico keys in the panel (Ayarlar → Online ödeme):
   `GET/PUT/DELETE /hair/payment-settings`, `POST /hair/payment-settings/test` (permission `hairSettings`).
   Keys are encrypted at `tenants/{t}/paymentSettings/iyzico` (same store as gym / rent-a-car).
2. The booking confirmation page reads `GET /hair/public/booking/:slug/appointments/:id?token=`;
   `depositPayable` is true when a deposit is due and the salon accepts card payments.
3. `POST .../appointments/:id/deposit?token=` `{ name, surname, email, identityNumber? }` returns
   `{ paymentSessionId, paymentPageUrl }`. The amount is the appointment's `depositAmount`.
4. iyzico calls `/payments/callback/iyzico/:id`; the payment is verified server-side and the
   appointment gets `depositPaidAmount`, `depositPaidAt`, `depositPaymentSessionId`. When the salon
   auto-confirms online bookings, a pending booking becomes `confirmed`.
   The browser returns to `/booking/:slug/confirm?id&token&paymentSession&status`; the page polls
   `GET .../appointments/:id/deposit/:sessionId?token=&reconcile=1`.
5. At POS checkout the deposit is one payment line `{ method: 'onlineDeposit', amount }`; it must
   equal `depositPaidAmount` and can be used once (`depositUsedAt` on the appointment).

Refunds of the card payment itself are made in the iyzico merchant panel.
`PAYMENT_RETURN_ORIGINS`, when set, must include `https://hair.odivon.com`.
