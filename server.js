
import crypto from 'node:crypto';
import express from 'express';
import cors from 'cors';

const app = express();
const PORT = process.env.PORT || 3000;

// === PAYHERO CONFIG ===
const AUTH_TOKEN = "Basic T2h5cWJBRXZSSkQ1dHhNc1F1bG06R29SRzgwTFFocW00Mm81TDBmMXAzQmU0bTgxVjFyYWRrcTlVUGhJbg==";
const ACCOUNT_ID = 5932;
const CHANNEL_ID = 6905;
const CHANNEL_LABEL = "6905 (KCB Account)";
const PAYHERO_URL = "https://backend.payhero.co.ke/api/v2/payments";
const CALLBACK_URL = "https://parero.vercel.app/api/callback";

// === TALKSASA SMS CONFIG ===
const TALKSASA_URL = "https://bulksms.talksasa.com/api/v3/sms/send";
const TALKSASA_TOKEN = "4900|vy9YEvxfrbKjZrbclTNI8zELTM5Mrme1wkMMOGsq6f450cb0";
const TALKSASA_SENDER_ID = "PROCALL";
const NOTIFY_PHONE = "254710911645"; // 0710911645
// ===========================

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

function normalizePhone(phone) {
    if (!phone) return 'N/A';
    let cleaned = String(phone).replace(/\D/g, '');
    if (cleaned.startsWith('0')) cleaned = `254${cleaned.slice(1)}`;
    else if (cleaned.startsWith('7') || cleaned.startsWith('1')) cleaned = `254${cleaned}`;
    return cleaned || String(phone);
}

function getKenyaDateTime() {
    const now = new Date();
    const date = now.toLocaleDateString('en-KE', {
        timeZone: 'Africa/Nairobi',
        year: 'numeric',
        month: 'short',
        day: '2-digit'
    });
    const time = now.toLocaleTimeString('en-KE', {
        timeZone: 'Africa/Nairobi',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: true
    });
    return { date, time };
}

async function sendPaymentNotification({ amount, payerPhone, mpesaToken }) {
    const { date, time } = getKenyaDateTime();
    const formattedPayer = normalizePhone(payerPhone);

    const message = [
        "PAYMENT RECEIVED",
        `Amount: KES ${amount}`,
        `From: ${formattedPayer}`,
        `M-Pesa Token: ${mpesaToken}`,
        `Channel: ${CHANNEL_LABEL}`,
        `Date: ${date}`,
        `Time: ${time}`
    ].join('\n');

    const payload = {
        recipient: NOTIFY_PHONE,
        sender_id: TALKSASA_SENDER_ID,
        type: "plain",
        message
    };

    const response = await fetch(TALKSASA_URL, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${TALKSASA_TOKEN}`,
            "Content-Type": "application/json",
            Accept: "application/json"
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15000)
    });

    const rawText = await response.text();
    let result;
    try {
        result = JSON.parse(rawText);
    } catch {
        result = { raw: rawText };
    }

    if (!response.ok || result?.status === 'error' || result?.success === false) {
        throw new Error(result?.message || result?.raw || `TalkSasa HTTP ${response.status}`);
    }

    return result;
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

app.post('/api/callback', async (req, res) => {
    console.log("PAYMENT CALLBACK RECEIVED");
    console.log(JSON.stringify(req.body, null, 2));

    latestCallback = getCallback(req.body);

    const resultCode = Number(latestCallback?.ResultCode ?? latestCallback?.result_code ?? latestCallback?.resultCode);

    if (resultCode === 0) {
        console.log("PAYMENT SUCCESS");

        const metaItems = latestCallback?.CallbackMetadata?.Item || [];
        const getMeta = (name) => metaItems.find((i) => i.Name === name)?.Value;

        const amount = latestCallback?.Amount ?? latestCallback?.amount ?? getMeta('Amount') ?? 'N/A';
        const payerPhone = latestCallback?.Phone ?? latestCallback?.phone ?? latestCallback?.MSISDN ?? getMeta('PhoneNumber') ?? 'N/A';
        const mpesaToken = latestCallback?.MpesaReceiptNumber ?? latestCallback?.mpesa_receipt ?? latestCallback?.mpesa_token ?? getMeta('MpesaReceiptNumber') ?? 'N/A';

        try {
            const smsRes = await sendPaymentNotification({ amount, payerPhone, mpesaToken });
            console.log("SMS NOTIFICATION SENT:", JSON.stringify(smsRes));
        } catch (smsError) {
            console.error("SMS NOTIFICATION FAILED:", smsError.message);
        }
    } else if (latestCallback?.ResultCode !== undefined || latestCallback?.result_code !== undefined) {
        console.log(`Payment status: ${resultCode} - ${latestCallback.ResultDesc || latestCallback.result_desc || ''}`);
    }

    return res.json({ received: true });
});

// Quick endpoint to verify TalkSasa SMS delivery directly
app.post('/api/test-sms', async (req, res) => {
    try {
        const result = await sendPaymentNotification({
            amount: req.body?.amount ?? 10,
            payerPhone: req.body?.phone ?? "254710911645",
            mpesaToken: req.body?.token ?? "TESTTOKEN123"
        });
        return res.json({ success: true, result });
    } catch (error) {
        console.error("TEST SMS ERROR:", error.message);
        return res.status(500).json({ success: false, error: error.message });
    }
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
