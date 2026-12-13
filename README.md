# Summer Tournament 2026 – Free Fire registration
Folders: `server/` (Express + PostgreSQL) and `client/` (React + Tailwind). No database changes are needed.

## Run (two terminals)
1. Server: `cd server && npm install && npm start`  (needs `server/.env`, see `.env.example`)
2. Client: `cd client && npm install && npm run dev`  → open the address it prints.
   Production: `npm run build`, then host `client/dist` on the same domain as `/api`.

## Configure UPI QR (server/.env)
Add: `UPI_ID=yourname@bank`, `UPI_PAYEE_NAME=Your Name`, `UPI_HOLD_MINUTES=30`, then restart the server.
Leave UPI_ID empty to switch UPI off. Optional client/.env: `VITE_SUPPORT_WHATSAPP`, `VITE_SUPPORT_EMAIL`.

## How payments work
- Razorpay: unchanged, verified automatically (signature + gateway check + webhook).
- UPI QR: the server fixes the amount (150/200) and builds the UPI link; the browser only draws the QR. A QR cannot prove payment, so the team is "pending verification" after submitting a 12-digit UTR. In Admin, match the UTR and amount with your bank/UPI app, then press **Verify payment** (or **Reject payment**).
- Slots: rejected teams free their slot; UPI teams that never submit a UTR are deleted after UPI_HOLD_MINUTES. Unpaid Razorpay attempts still hold a slot until you delete them in Admin (unchanged behaviour).
