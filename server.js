
import crypto from 'node:crypto';
import express from 'express';
import cors from 'cors';

const app = express();
const PORT = process.env.PORT || 3000;

// === CONFIG ===
const AUTH_TOKEN = "Basic T2h5cWJBRXZSSkQ1dHhNc1F1bG06R29SRzgwTFFocW00Mm81TDBmMXAzQmU0bTgxVjFyYWRrcTlVUGhJbg==";
const ACCOUNT_ID = 5932;
const CHANNEL_ID = 6905;
const PAYHERO_URL = "https://backend.payhero.co.ke/api/v2/payments";

const CALLBACK_URL = "https://parero.vercel.app/api/callback";
// =================

app.use(cors());
app.use(express.json());
app.use(express.static('public'));

let latestCallback = null;

app.use((req, res, next) => {
    res.setHeader('ngrok-skip-browser-warning', 'true');
    next();
});

function getCallback(payload) {
    return payload?.response || payload?.Body?.stkCallback || payload?.stkCallback || payload;
}

app.post('/api/stk-push', async (req, res) => {
    let { amount, phone_number } = req.body || {};
    amount = Number(amount);

    if (!Number.isFinite(amount) || amount <= 0 || !phone_number) {
        return res.status(400).json({ success: false, error: "A positive amount and phone_number are required" });
    }

    phone_number = String(phone_number).replace(/\D/g, '');
    if (phone_number.startsWith('0')) phone_number = `254${phone_number.slice(1)}`;
    else if (phone_number.startsWith('7') || phone_number.startsWith('1')) phone_number = `254${phone_number}`;
    if (!/^254[17]\d{8}$/.test(phone_number)) {
        return res.status(400).json({ success: false, error: "Enter a valid Kenyan mobile number" });
    }

    const external_reference = `INV-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
    const payload = {
        account_id: ACCOUNT_ID,
        amount,
        phone_number,
        channel_id: CHANNEL_ID,
        provider: "m-pesa",
        external_reference,
        callback_url: CALLBACK_URL
    };

    latestCallback = null;

    try {
        const response = await fetch(PAYHERO_URL, {
            method: 'POST',
            headers: {
                Authorization: AUTH_TOKEN,
                "Content-Type": "application/json"
            },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(20000)
        });
        const responseBody = await response.json();
        const paymentData = responseBody?.response && typeof responseBody.response === 'object'
            ? responseBody.response
            : responseBody;

        if (!response.ok || responseBody?.success === false || responseBody?.status === false) {
            const errorMessage = responseBody?.message || responseBody?.error || `PayHero returned HTTP ${response.status}`;
            console.error("STK PUSH ERROR:", errorMessage);
            return res.status(502).json({ success: false, error: "STK push failed", message: errorMessage });
        }

        return res.json({
            success: true,
            message: "STK push sent",
            external_reference,
            transaction_id: external_reference,
            CheckoutRequestID: paymentData.CheckoutRequestID || paymentData.checkout_request_id || null,
            MerchantRequestID: paymentData.MerchantRequestID || paymentData.merchant_request_id || null,
            MpesaReceiptNumber: paymentData.MpesaReceiptNumber || paymentData.mpesa_receipt || paymentData.mpesa_token || null
        });
    } catch (error) {
        console.error("STK PUSH ERROR:", error.message);
        return res.status(502).json({ success: false, error: "STK push failed" });
    }
});

app.post('/api/callback', (req, res) => {
    console.log("PAYMENT CALLBACK RECEIVED");
    console.log(JSON.stringify(req.body, null, 2));

    latestCallback = getCallback(req.body);

    if (Number(latestCallback?.ResultCode ?? latestCallback?.result_code ?? latestCallback?.resultCode) === 0) {
        console.log("PAYMENT SUCCESS");
    } else if (latestCallback?.ResultCode !== undefined || latestCallback?.result_code !== undefined) {
        console.log(`Payment status: ${latestCallback.ResultCode ?? latestCallback.result_code} - ${latestCallback.ResultDesc || latestCallback.result_desc || ''}`);
    }

    return res.json({ received: true });
});

app.get('/api/status', (req, res) => {
    if (!latestCallback) {
        return res.json({ status: false, message: "Waiting for callback..." });
    }
    return res.json({ status: true, response: latestCallback });
});

app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});
